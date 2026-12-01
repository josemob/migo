import { Expo, type ExpoPushMessage } from 'expo-server-sdk';
import type { Prisma } from '@prisma/client';
import { prisma } from '../../config/prisma';

const expo = new Expo();

/** App que recibe el aviso: Migo (dueños) o Migo Vet (profesionales). */
export type PushApp = 'client' | 'vet';

/**
 * Destino por tipo de aviso. Una misma cuenta puede estar abierta en las dos apps (p. ej. un
 * tester con el mismo Gmail): sin esto, una emergencia para el vet también le sonaba en Migo
 * cliente. null = ambas apps (chat, avisos del administrador).
 */
const APP_BY_TYPE: Record<string, PushApp> = {
  emergency: 'vet',
  'appointment-request': 'vet',
  staff_invite: 'vet',
  staff_removed: 'vet',
  appointment: 'client', // al dueño; el aviso al equipo cuando el dueño cancela pasa { app: 'vet' }
  PET_FOUND: 'client',
};

/** Registra (o actualiza) un Expo push token para un usuario y la app desde la que se registró. */
export async function registerPushToken(userId: string, token: string, platform?: string, app?: PushApp) {
  if (!Expo.isExpoPushToken(token)) return;
  await prisma.pushToken.upsert({
    where: { token },
    create: { userId, token, platform, app },
    update: { userId, platform, ...(app ? { app } : {}) },
  });
}

/** Baja de un token (al cerrar sesión). Solo el dueño del token puede darlo de baja. */
export async function removePushToken(token: string, userId: string) {
  await prisma.pushToken.deleteMany({ where: { token, userId } });
}

interface PushPayload {
  title: string;
  body: string;
  data?: Record<string, unknown>;
}

/**
 * Envía una notificación push a todos los devices de un usuario.
 * Nunca lanza: si Expo/FCM falla, se registra el error pero no rompe el flujo.
 */
export async function sendPush(userId: string, payload: PushPayload, opts: { app?: PushApp | null } = {}) {
  const type = typeof payload.data?.type === 'string' ? payload.data.type : null;
  const app: PushApp | null = opts.app !== undefined ? opts.app : (type ? APP_BY_TYPE[type] ?? null : null);
  // Bandeja de la campana: se guarda siempre (aunque el usuario tenga las push apagadas
  // o no tenga el teléfono registrado), para que la vea al abrir la app.
  try {
    // Los mensajes de chat NO van a la campana: tienen su propio contador en la pestaña Chats
    // y llenarían la bandeja con cada mensaje.
    if (type !== 'chat') await prisma.notification.create({
      data: {
        userId,
        title: payload.title,
        body: payload.body,
        type,
        app,
        data: (payload.data ?? undefined) as Prisma.InputJsonValue | undefined,
      },
    });
  } catch (e) {
    console.error('[push] no se pudo guardar en la bandeja', e instanceof Error ? e.message : e);
  }
  try {
    // Respeta la preferencia del usuario: si desactivó las push, no se le envían.
    const pref = await prisma.user.findUnique({ where: { id: userId }, select: { notifyPush: true } });
    if (pref && !pref.notifyPush) return;
    // Solo los teléfonos de la app destino. Los tokens sin app (versiones viejas que no lo
    // informaban) siguen recibiendo todo, para no cortarle las emergencias a un Migo Vet viejo.
    const tokens = await prisma.pushToken.findMany({
      where: { userId, ...(app ? { OR: [{ app }, { app: null }] } : {}) },
      select: { token: true, app: true },
    });
    const messages: ExpoPushMessage[] = tokens
      .map((t) => t.token)
      .filter((t) => Expo.isExpoPushToken(t))
      .map((to) => ({ to, sound: 'default', title: payload.title, body: payload.body, data: payload.data ?? {} }));

    // Si el usuario tiene las dos apps (avisos para ambas), cada app va en su propio lote.
    const appOf = new Map(tokens.map((t) => [t.token, t.app ?? 'unknown']));
    await deliver(messages, (to) => appOf.get(to) ?? 'unknown');
  } catch (e) {
    console.error('[push] sendPush failed', e);
  }
}

/**
 * Entrega mensajes a Expo y devuelve cuántos aceptó.
 *
 * Expo rechaza un lote ENTERO si mezcla teléfonos de dos proyectos (Migo y Migo Vet son
 * proyectos distintos). Por eso: (1) se agrupa por app cuando se conoce y (2) si un lote falla,
 * se reintenta mensaje por mensaje. Limpia los tokens que ya no existen.
 */
async function deliver(messages: ExpoPushMessage[], groupOf?: (to: string) => string): Promise<number> {
  if (!messages.length) return 0;
  const groups = new Map<string, ExpoPushMessage[]>();
  for (const m of messages) {
    const key = groupOf ? groupOf(m.to as string) : 'all';
    groups.set(key, [...(groups.get(key) ?? []), m]);
  }
  let sent = 0;
  const handle = (chunk: ExpoPushMessage[], tickets: Awaited<ReturnType<Expo['sendPushNotificationsAsync']>>) => {
    tickets.forEach((ticket, i) => {
      if (ticket.status === 'ok') sent++;
      else if (ticket.status === 'error' && ticket.details?.error === 'DeviceNotRegistered') {
        const bad = (chunk[i]?.to as string) ?? '';
        if (bad) void prisma.pushToken.deleteMany({ where: { token: bad } });
      }
    });
  };
  for (const group of groups.values()) {
    for (const chunk of expo.chunkPushNotifications(group)) {
      try {
        handle(chunk, await expo.sendPushNotificationsAsync(chunk));
      } catch (e) {
        if (chunk.length === 1) {
          console.error('[push] envío falló', e instanceof Error ? e.message : e);
          continue;
        }
        // Lote mixto u otro error de lote: uno por uno.
        for (const m of chunk) {
          try {
            handle([m], await expo.sendPushNotificationsAsync([m]));
          } catch (err) {
            console.error('[push] envío individual falló', err instanceof Error ? err.message : err);
          }
        }
      }
    }
  }
  return sent;
}

/**
 * Envío masivo (marketing): manda una notificación a una lista de tokens.
 * Devuelve cuántos se enviaron OK. Limpia tokens inválidos. Nunca lanza.
 */
export async function sendBulkPush(tokens: string[], payload: PushPayload): Promise<{ sent: number }> {
  try {
    const valid = Array.from(new Set(tokens)).filter((t) => Expo.isExpoPushToken(t));
    if (!valid.length) return { sent: 0 };
    // App de cada token (para no mezclar proyectos de Expo en un mismo lote).
    const rows = await prisma.pushToken.findMany({ where: { token: { in: valid } }, select: { token: true, app: true } });
    const appOf = new Map(rows.map((r) => [r.token, r.app ?? 'unknown']));
    const messages: ExpoPushMessage[] = valid.map((to) => ({
      to, sound: 'default', title: payload.title, body: payload.body, data: payload.data ?? {},
    }));
    return { sent: await deliver(messages, (to) => appOf.get(to) ?? 'unknown') };
  } catch (e) {
    console.error('[push] sendBulkPush failed', e);
    return { sent: 0 };
  }
}
