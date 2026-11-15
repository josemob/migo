import { useState } from 'react';
import { Image, Pressable, ScrollView, Share, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api';
import { appAlert } from '../lib/dialog';
import { editField } from '../lib/editField';
import { pickPhotoAsDataUri } from '../lib/photo';
import { Loading } from '../components/ui';
import { TabIcon } from '../components/TabIcon';
import { BackButton } from '../components/BackButton';
import { cardShadow, colors, radius } from '../theme';

interface Ficha {
  id: string;
  name: string;
  breed?: string;
  species: string;
  birthDate?: string;
  weightKg?: string;
  color?: string;
  microchip?: string;
  photoUrl?: string;
  alias?: string;
  size?: string;
  specialCondition?: string;
  frequentVet?: string;
  lostMode?: boolean;
  lostSince?: string | null;
  lostMessage?: string | null;
  allergies: { substance: string }[];
  conditions: { name: string }[];
  vaccinations: { nextDueAt?: string }[];
  records: { clinic?: { name: string } }[];
}

const ageText = (iso?: string) => {
  if (!iso) return '—';
  const b = new Date(iso);
  if (Number.isNaN(b.getTime())) return '—';
  const now = new Date();
  let months = (now.getFullYear() - b.getFullYear()) * 12 + (now.getMonth() - b.getMonth());
  const years = Math.floor(months / 12);
  months = months % 12;
  return `${years} año${years === 1 ? '' : 's'}${months ? ` y ${months} meses` : ''}`;
};

export default function PetProfileScreen({ route, navigation }: { route: any; navigation: any }) {
  const { id } = route.params ?? {};
  const qc = useQueryClient();
  const insets = useSafeAreaInsets();
  const { data, isLoading, isError, error, refetch } = useQuery({ queryKey: ['pet', id], queryFn: () => api<Ficha>(`/me/pets/${id}`) });

  const del = useMutation({
    mutationFn: () => api(`/me/pets/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['pets'] });
      navigation.goBack();
    },
    onError: (e) => appAlert('No se pudo eliminar', e instanceof Error ? e.message : 'Intenta de nuevo'),
  });

  const [photoOverride, setPhotoOverride] = useState<string | null>(null);
  const changePhoto = async () => {
    const uri = await pickPhotoAsDataUri();
    if (!uri) return;
    setPhotoOverride(uri);
    try {
      await api(`/me/pets/${id}`, { method: 'PATCH', body: { photoUrl: uri } });
      qc.invalidateQueries({ queryKey: ['pet', id] });
      qc.invalidateQueries({ queryKey: ['pets'] });
    } catch (e) {
      appAlert('No se pudo guardar la foto', e instanceof Error ? e.message : 'Intenta de nuevo');
    }
  };

  const patch = async (body: Record<string, unknown>) => {
    await api(`/me/pets/${id}`, { method: 'PATCH', body });
    qc.invalidateQueries({ queryKey: ['pet', id] });
    qc.invalidateQueries({ queryKey: ['pets'] });
  };
  const editText = (title: string, field: string, current?: string, multiline = false) =>
    editField({ title, value: current ?? '', multiline, onSave: (v) => patch({ [field]: v.trim() || null }) });
  // Tamaño en centímetros (solo número). Se guarda como "45 cm" para que se lea igual en todas partes.
  const editSize = () =>
    editField({
      title: 'Tamaño (cm)',
      value: sizeCm(data?.size) ?? '',
      placeholder: 'Ej. 45',
      numeric: true,
      onSave: async (v) => {
        const clean = v.replace(',', '.').trim();
        if (!clean) return patch({ size: '' }); // el servidor acepta texto, no null
        const n = Number(clean);
        if (!isFinite(n) || n <= 0 || n > 300) throw new Error('Escribe solo el número en centímetros, por ejemplo 45.');
        return patch({ size: `${Number(n.toFixed(1))} cm` });
      },
    });
  const editNum = (title: string, field: string, current?: string) =>
    editField({ title, value: current ?? '', numeric: true, onSave: (v) => patch({ [field]: v ? Number(v.replace(',', '.')) : null }) });

  if (isLoading) return <Loading />;
  if (isError || !data) {
    // Antes: spinner infinito sin salida cuando fallaba la carga.
    return (
      <SafeAreaView style={styles.safe} edges={['top']}>
        <View style={styles.header}>
          <BackButton onPress={() => navigation.goBack()} />
          <Text style={styles.headerTitle}>Perfil</Text>
          <View style={{ width: 44 }} />
        </View>
        <View style={{ paddingHorizontal: 16, paddingVertical: 20, gap: 12 }}>
          <Text style={styles.sub}>{error instanceof Error ? error.message : 'No pudimos cargar el perfil.'}</Text>
          <Pressable style={[styles.delBtn, { borderColor: colors.brand }]} onPress={() => void refetch()}>
            <Text style={[styles.delText, { color: colors.brand }]}>Reintentar</Text>
          </Pressable>
        </View>
      </SafeAreaView>
    );
  }

  // El backend puede omitir relaciones vacías: normalizamos a [] antes de renderizar.
  const vaccinations = data.vaccinations ?? [];
  const allergies = data.allergies ?? [];
  const records = data.records ?? [];
  const vaxOk = vaccinations.every((v) => !v.nextDueAt || new Date(v.nextDueAt) > new Date());
  const vet = data.frequentVet ?? records.find((r) => r.clinic)?.clinic?.name;
  const allergiesStr = allergies.map((a) => a.substance).join(', ');
  // Fecha válida -> "AAAA-MM-DD"; inválida/ausente -> ''. Antes `toISOString()` lanzaba
  // RangeError con una fecha mal guardada y la pantalla no abría.
  const birth = data.birthDate ? new Date(data.birthDate) : null;
  const birthValid = !!birth && !Number.isNaN(birth.getTime());
  const birthISO = birthValid && birth ? birth.toISOString().slice(0, 10) : '';

  const confirmDelete = () =>
    appAlert(`Eliminar perfil de ${data.name}`, 'Se borrará su perfil e historial. Esta acción es permanente.', [
      { text: 'Cancelar', style: 'cancel' },
      { text: 'Eliminar', style: 'destructive', onPress: () => del.mutate() },
    ]);

  // ─── Extravío ───────────────────────────────────────────────────────────────
  const refrescarExtravio = () => {
    qc.invalidateQueries({ queryKey: ['pet', id] });
    qc.invalidateQueries({ queryKey: ['pet-tag', id] });
    qc.invalidateQueries({ queryKey: ['pets'] });
  };

  const reportarExtravio = () =>
    editField({
      title: `Mensaje para quien encuentre a ${data.name} (opcional)`,
      value: '',
      multiline: true,
      onSave: async (v) => {
        // Sin código público la alerta no se vería en ninguna parte: si la placa
        // todavía no existía, se crea aquí (el endpoint es idempotente).
        await api(`/me/pets/${id}/tag`, { method: 'POST' });
        await api(`/me/pets/${id}/lost`, { method: 'PATCH', body: { lostMode: true, lostMessage: v.trim() || null } });
        refrescarExtravio();
      },
    });

  const yaVolvio = () =>
    appAlert(`¿${data.name} ya está en casa?`, 'Se quita la alerta de su ficha pública y tu teléfono vuelve a ocultarse.', [
      { text: 'Cancelar', style: 'cancel' },
      {
        text: 'Sí, ya volvió',
        onPress: async () => {
          try {
            await api(`/me/pets/${id}/lost`, { method: 'PATCH', body: { lostMode: false } });
            refrescarExtravio();
          } catch (e) {
            appAlert('No se pudo guardar', e instanceof Error ? e.message : 'Intenta de nuevo');
          }
        },
      },
    ]);

  const compartirFicha = async () => {
    try {
      const t = await api<{ url: string }>(`/me/pets/${id}/tag`, { method: 'POST' });
      await Share.share({ message: `${data.name} se perdió. Si tienes información, avisa aquí: ${t.url}` });
    } catch (e) {
      appAlert('No se pudo compartir', e instanceof Error ? e.message : 'Intenta de nuevo');
    }
  };

  const desde = data.lostSince ? new Date(data.lostSince) : null;
  const fechaExtravio = desde && !Number.isNaN(desde.getTime())
    ? desde.toLocaleDateString('es-VE', { day: 'numeric', month: 'long' })
    : null;

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.header}>
        <BackButton onPress={() => navigation.goBack()} />
        <Text style={styles.headerTitle}>Perfil de {data.name}</Text>
        <View style={{ width: 44 }} />
      </View>

      <ScrollView contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 20, paddingBottom: insets.bottom + 40 }} showsVerticalScrollIndicator={false}>
        {/* Card principal */}
        <View style={styles.hero}>
          <Pressable style={styles.avatarWrap} onPress={changePhoto}>
            {photoOverride ?? data.photoUrl ? (
              <Image source={{ uri: (photoOverride ?? data.photoUrl) as string }} style={styles.avatar} />
            ) : (
              <View style={[styles.avatar, styles.avatarPh]}>
                <Text style={{ fontSize: 34 }}>{data.species === 'CAT' ? '🐱' : '🐶'}</Text>
              </View>
            )}
            <View style={styles.editBadge}>
              <TabIcon name="edit" color={colors.white} size={13} />
            </View>
          </Pressable>
          <View style={{ flex: 1 }}>
            <Text style={styles.name}>{data.name}</Text>
            <Text style={styles.sub}>{data.breed} · {ageText(data.birthDate)}</Text>
            <View style={[styles.badge, { backgroundColor: vaxOk ? '#DCF5E4' : '#FDECEC' }]}>
              <Text style={{ color: vaxOk ? colors.green : colors.red, fontWeight: '700', fontSize: 12 }}>
                {vaxOk ? 'Salud al día' : 'Requiere atención'}
              </Text>
            </View>
          </View>
        </View>

        {/* Alerta de extravío: arriba de todo mientras esté activa */}
        {data.lostMode && (
          <View style={styles.lost}>
            <View style={styles.lostHead}>
              <View style={styles.lostDot} />
              <Text style={styles.lostTitle}>
                {data.name} se perdió{fechaExtravio ? ` el ${fechaExtravio}` : ''}
              </Text>
            </View>
            {data.lostMessage ? <Text style={styles.lostMsg}>{data.lostMessage}</Text> : null}
            <View style={styles.lostActions}>
              <Pressable style={[styles.lostBtn, styles.lostBtnMain]} onPress={compartirFicha}>
                <TabIcon name="share" color={colors.white} size={16} />
                <Text style={styles.lostBtnMainTxt}>Compartir su ficha</Text>
              </Pressable>
              <Pressable style={styles.lostBtn} onPress={yaVolvio}>
                <Text style={styles.lostBtnTxt}>Ya volvió a casa</Text>
              </Pressable>
            </View>
            <Pressable onPress={() => navigation.navigate('PetTag', { id, name: data.name })} hitSlop={8}>
              <Text style={styles.lostLink}>Ver placa y avisos recibidos ›</Text>
            </Pressable>
          </View>
        )}

        {/* Stats */}
        <View style={styles.stats}>
          <Stat label="Peso" value={data.weightKg ? `${data.weightKg} Kg` : '—'} onEdit={() => editNum('Peso (Kg)', 'weightKg', data.weightKg ? String(data.weightKg) : '')} />
          <Stat label="Tamaño" value={sizeDisplay(data.size)} onEdit={editSize} />
          <Stat label="Microchip" value={data.microchip ? `#${data.microchip}` : '—'} onEdit={() => editText('Microchip', 'microchip', data.microchip)} />
        </View>

        <Text style={styles.section}>Detalles Básicos</Text>
        <View style={styles.card}>
          <Field
            label="Fecha de Nacimiento"
            value={birthValid && birth ? birth.toLocaleDateString('es-VE', { day: 'numeric', month: 'long', year: 'numeric' }) : '—'}
            onEdit={() =>
              editField({
                title: 'Fecha de Nacimiento (AAAA-MM-DD)',
                value: birthISO,
                onSave: (v) => {
                  const t = v.trim();
                  if (!t) return patch({ birthDate: null });
                  // Validamos antes de guardar: una fecha inválida rompía el perfil al abrirlo.
                  if (!/^\d{4}-\d{2}-\d{2}$/.test(t) || Number.isNaN(new Date(t).getTime())) {
                    throw new Error('Usa el formato AAAA-MM-DD, por ejemplo 2020-05-14.');
                  }
                  return patch({ birthDate: t });
                },
              })
            }
          />
          <Field label="Color de Pelaje" value={data.color ?? '—'} onEdit={() => editText('Color de Pelaje', 'color', data.color)} border />
          <Field label="Alias de Cariño" value={data.alias ?? '—'} onEdit={() => editText('Alias de Cariño', 'alias', data.alias)} border />
        </View>

        <Text style={styles.section}>Salud y Alergias</Text>
        <View style={styles.card}>
          <Field
            label="Alergias Conocidas"
            value={allergiesStr || 'Ninguna conocida'}
            valueColor={allergies.length ? colors.red : undefined}
            onEdit={() => editField({ title: 'Alergias Conocidas', value: allergiesStr, multiline: true, onSave: (v) => patch({ allergiesText: v }) })}
          />
          <Field label="Condición Especial" value={data.specialCondition ?? '—'} onEdit={() => editText('Condición Especial', 'specialCondition', data.specialCondition, true)} border />
          <Field label="Veterinaria Frecuente" value={vet ?? '—'} onEdit={() => editText('Veterinaria Frecuente', 'frequentVet', data.frequentVet)} border />
        </View>

        <Text style={styles.section}>Acciones</Text>
        <View style={styles.card}>
          <Action icon="file" label="Ver expediente médico" onPress={() => navigation.navigate('PetDetail', { id, name: data.name })} />
          <Action icon="calendar" label="Calendario de cuidados" onPress={() => navigation.navigate('Tabs', { screen: 'Citas' })} border />
          <Action icon="syringe" label="Cartilla de vacunación" onPress={() => navigation.navigate('VaccineCard', { id, name: data.name })} border />
          <Action icon="qr" label="Placa QR de identificación" onPress={() => navigation.navigate('PetTag', { id, name: data.name })} border />
          {!data.lostMode && <Action icon="bell" label="Reportar extravío" onPress={reportarExtravio} border danger />}
        </View>

        <Pressable style={styles.delBtn} onPress={confirmDelete} disabled={del.isPending}>
          <Text style={styles.delText}>{del.isPending ? 'Eliminando…' : `Eliminar perfil de ${data.name}`}</Text>
        </Pressable>
      </ScrollView>
    </SafeAreaView>
  );
}

/** "45 cm" / "45" -> "45" (para editar). null si es un valor antiguo en texto ("Mediano"). */
function sizeCm(size?: string | null): string | null {
  const m = size?.trim().match(/^(\d+(?:[.,]\d+)?)\s*(cm)?$/i);
  return m ? m[1].replace(',', '.') : null;
}

/** Tamaño para mostrar: "45 cm"; los valores antiguos en texto se muestran tal cual. */
function sizeDisplay(size?: string | null): string {
  if (!size?.trim()) return '—';
  const cm = sizeCm(size);
  return cm ? `${cm} cm` : size;
}

// Toda la tarjeta / fila es tocable para editar (antes solo el lápiz, muy pequeño).
// El lápiz queda como indicador visual.
function Stat({ label, value, onEdit }: { label: string; value: string; onEdit: () => void }) {
  return (
    <Pressable
      style={({ pressed }) => [styles.stat, pressed && styles.pressed]}
      onPress={onEdit}
      accessibilityRole="button"
      accessibilityLabel={`Editar ${label}`}
    >
      <View style={styles.statEdit} pointerEvents="none">
        <TabIcon name="edit" color={colors.muted} size={14} />
      </View>
      <Text style={styles.statLabel}>{label}</Text>
      <Text style={styles.statValue} numberOfLines={1}>{value}</Text>
    </Pressable>
  );
}

function Field({ label, value, onEdit, border, valueColor }: { label: string; value: string; onEdit: () => void; border?: boolean; valueColor?: string }) {
  return (
    <Pressable
      style={({ pressed }) => [styles.field, border && styles.fieldBorder, pressed && styles.pressed]}
      onPress={onEdit}
      accessibilityRole="button"
      accessibilityLabel={`Editar ${label}`}
    >
      <View style={{ flex: 1 }}>
        <Text style={styles.fieldLabel}>{label}</Text>
        <Text style={[styles.fieldValue, valueColor && { color: valueColor }]}>{value}</Text>
      </View>
      <TabIcon name="edit" color={colors.muted} size={16} />
    </Pressable>
  );
}

function Action({ icon, label, onPress, border, danger }: { icon: string; label: string; onPress: () => void; border?: boolean; danger?: boolean }) {
  return (
    <Pressable style={[styles.action, border && styles.fieldBorder]} onPress={onPress}>
      <TabIcon name={icon} color={danger ? colors.red : colors.brand} size={20} />
      <Text style={[styles.actionLabel, danger && { color: colors.red }]}>{label}</Text>
      <Text style={styles.chevron}>›</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.canvas },
  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 8 },
  back: { width: 44, height: 44, borderRadius: 12, backgroundColor: colors.white, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: colors.border },
  backArrow: { fontSize: 22, color: colors.text },
  headerTitle: { flex: 1, textAlign: 'center', fontSize: 18, fontWeight: '800', color: colors.text },

  hero: { flexDirection: 'row', alignItems: 'center', gap: 16, backgroundColor: colors.white, borderRadius: radius.lg, padding: 16, borderWidth: 2, borderColor: colors.accent, boxShadow: cardShadow },
  avatarWrap: { position: 'relative' },
  avatar: { width: 76, height: 76, borderRadius: 18 },
  avatarPh: { backgroundColor: '#EFE3F5', alignItems: 'center', justifyContent: 'center' },
  editBadge: { position: 'absolute', top: -6, right: -6, width: 28, height: 28, borderRadius: 14, backgroundColor: colors.brand, alignItems: 'center', justifyContent: 'center', borderWidth: 2, borderColor: colors.white },
  name: { fontSize: 24, fontWeight: '800', color: colors.text },
  sub: { fontSize: 15, color: colors.muted, marginTop: 2 },
  badge: { alignSelf: 'flex-start', borderRadius: radius.full, paddingHorizontal: 12, paddingVertical: 4, marginTop: 8 },

  lost: { marginTop: 16, backgroundColor: '#FDF1F1', borderRadius: radius.lg, borderWidth: 2, borderColor: colors.red, padding: 16, gap: 10 },
  lostHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  lostDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: colors.red },
  lostTitle: { flex: 1, fontSize: 17, fontWeight: '800', color: colors.redDark },
  lostMsg: { fontSize: 15, color: colors.text, lineHeight: 21 },
  lostActions: { flexDirection: 'row', gap: 10 },
  lostBtn: { flex: 1, height: 46, borderRadius: 12, flexDirection: 'row', gap: 6, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.white, borderWidth: 1.5, borderColor: colors.red },
  lostBtnMain: { backgroundColor: colors.red },
  lostBtnTxt: { fontSize: 15, fontWeight: '700', color: colors.red },
  lostBtnMainTxt: { fontSize: 15, fontWeight: '700', color: colors.white },
  lostLink: { fontSize: 14, fontWeight: '700', color: colors.brand },

  stats: { flexDirection: 'row', gap: 12, marginTop: 16 },
  stat: { flex: 1, backgroundColor: colors.white, borderRadius: radius.md, padding: 14, boxShadow: cardShadow },
  statEdit: { position: 'absolute', top: 10, right: 10 },
  statLabel: { fontSize: 13, color: colors.muted, textAlign: 'center' },
  statValue: { fontSize: 17, fontWeight: '800', color: colors.text, textAlign: 'center', marginTop: 4 },

  section: { fontSize: 15, color: colors.muted, fontWeight: '600', marginTop: 24, marginBottom: 10, marginLeft: 4 },
  // overflow: el fondo de "presionado" de la primera/última fila respeta las esquinas.
  card: { backgroundColor: colors.white, borderRadius: radius.lg, boxShadow: cardShadow, overflow: 'hidden' },
  field: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 16 },
  fieldBorder: { borderTopWidth: 1, borderTopColor: '#F0ECF3' },
  pressed: { backgroundColor: '#F7F2FA' },
  fieldLabel: { fontSize: 13, color: colors.muted },
  fieldValue: { fontSize: 16, color: colors.text, marginTop: 3 },

  action: { flexDirection: 'row', alignItems: 'center', gap: 14, padding: 16 },
  actionLabel: { flex: 1, fontSize: 16, fontWeight: '600', color: colors.text },
  chevron: { fontSize: 24, color: '#C9BBD3' },

  delBtn: { marginTop: 24, height: 56, borderRadius: 16, borderWidth: 1.5, borderColor: colors.red, alignItems: 'center', justifyContent: 'center' },
  delText: { color: colors.red, fontSize: 16, fontWeight: '800' },
});
