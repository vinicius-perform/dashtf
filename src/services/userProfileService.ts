import { supabase } from '../lib/supabase';
import { resolveUserAccess } from './userManagementService';

export type AvatarPresetId = 'neon' | 'obsidian' | 'emerald' | 'sky' | 'violet' | 'amber';

export interface UserProfilePreferences {
  display_name: string;
  role_title: string;
  avatar_url: string | null;
  avatar_initials: string;
  avatar_preset_id: AvatarPresetId;
  updated_at?: string;
}

export interface AvatarPresetOption {
  id: AvatarPresetId;
  label: string;
  bgClass: string;
  textClass: string;
  ringClass: string;
}

export const AVATAR_PRESETS: AvatarPresetOption[] = [
  {
    id: 'neon',
    label: 'Preto + Neon',
    bgClass: 'bg-zinc-900',
    textClass: 'text-brand-neon',
    ringClass: 'ring-lime-300'
  },
  {
    id: 'obsidian',
    label: 'Preto + Branco',
    bgClass: 'bg-zinc-950',
    textClass: 'text-white',
    ringClass: 'ring-zinc-400'
  },
  {
    id: 'emerald',
    label: 'Esmeralda',
    bgClass: 'bg-emerald-600',
    textClass: 'text-white',
    ringClass: 'ring-emerald-300'
  },
  {
    id: 'sky',
    label: 'Azul',
    bgClass: 'bg-sky-600',
    textClass: 'text-white',
    ringClass: 'ring-sky-300'
  },
  {
    id: 'violet',
    label: 'Roxo',
    bgClass: 'bg-violet-600',
    textClass: 'text-white',
    ringClass: 'ring-violet-300'
  },
  {
    id: 'amber',
    label: 'Âmbar',
    bgClass: 'bg-amber-500',
    textClass: 'text-zinc-950',
    ringClass: 'ring-amber-300'
  }
];

export const ROLE_SUGGESTIONS = [
  'Supervisor',
  'Head de Tráfego',
  'Gestor de Tráfego',
  'Diretor de Performance',
  'Administrador',
  'Analista de Mídia'
];

const PROFILE_STORAGE_PREFIX = 'dashtf_user_profile_v1_';

export function getAvatarPreset(presetId?: string | null): AvatarPresetOption {
  return AVATAR_PRESETS.find(p => p.id === presetId) || AVATAR_PRESETS[0];
}

export function deriveInitials(nameOrEmail?: string | null): string {
  const clean = String(nameOrEmail || '').trim();
  if (!clean) return 'US';

  if (clean.includes('@')) {
    const prefix = clean.split('@')[0];
    const dotParts = prefix.split(/[._-]+/).filter(Boolean);
    if (dotParts.length >= 2) {
      return (dotParts[0][0] + dotParts[1][0]).toUpperCase();
    }
    return prefix.slice(0, 2).toUpperCase();
  }

  const words = clean.split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    return (words[0][0] + words[words.length - 1][0]).toUpperCase();
  }
  return words[0].slice(0, 2).toUpperCase();
}

export function buildDefaultProfileFromSession(session: any): UserProfilePreferences {
  const user = session?.user;
  const userEmail: string = user?.email || '';
  const meta = user?.user_metadata || {};

  const fallbackName: string =
    meta.display_name ||
    meta.name ||
    user?.name ||
    (userEmail ? userEmail.split('@')[0] : 'Usuário');

  const access = resolveUserAccess(session);
  const isSuper = userEmail.toLowerCase().includes('viniciusmarinhods');
  const fallbackRole =
    meta.role_title ||
    (isSuper ? 'Supervisor' : access.isAdmin ? 'Administrador' : 'Gestor de Tráfego');

  const initials =
    typeof meta.avatar_initials === 'string' && meta.avatar_initials.trim()
      ? meta.avatar_initials.trim().slice(0, 3).toUpperCase()
      : deriveInitials(meta.display_name || meta.name || user?.name || userEmail);

  const presetId: AvatarPresetId = AVATAR_PRESETS.some(p => p.id === meta.avatar_preset_id)
    ? (meta.avatar_preset_id as AvatarPresetId)
    : 'neon';

  const avatarUrl =
    typeof meta.avatar_url === 'string' && meta.avatar_url.trim() ? meta.avatar_url.trim() : null;

  return {
    display_name: fallbackName,
    role_title: fallbackRole,
    avatar_url: avatarUrl,
    avatar_initials: initials,
    avatar_preset_id: presetId,
    updated_at: meta.profile_updated_at || undefined
  };
}

function getStorageKey(userId?: string | null): string {
  return `${PROFILE_STORAGE_PREFIX}${userId || 'default'}`;
}

export function readLocalUserProfile(userId?: string | null): UserProfilePreferences | null {
  try {
    const raw = localStorage.getItem(getStorageKey(userId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<UserProfilePreferences>;
    if (!parsed || typeof parsed !== 'object') return null;
    if (!parsed.display_name && !parsed.role_title && !parsed.avatar_url) return null;
    return {
      display_name: String(parsed.display_name || '').trim(),
      role_title: String(parsed.role_title || '').trim(),
      avatar_url: parsed.avatar_url ? String(parsed.avatar_url).trim() : null,
      avatar_initials: String(parsed.avatar_initials || '').trim().slice(0, 3).toUpperCase(),
      avatar_preset_id: getAvatarPreset(parsed.avatar_preset_id).id,
      updated_at: parsed.updated_at
    };
  } catch {
    return null;
  }
}

export function resolveUserProfile(session: any): UserProfilePreferences {
  const fromSession = buildDefaultProfileFromSession(session);
  const userId = session?.user?.id;
  const local = readLocalUserProfile(userId);

  if (!local) return fromSession;

  const localTs = Date.parse(local.updated_at || '') || 0;
  const cloudTs = Date.parse(fromSession.updated_at || '') || 0;

  // Se o Supabase Auth tiver um update mais recente (outro dispositivo), usa a nuvem; senão mantém o local
  if (cloudTs > localTs) {
    return fromSession;
  }

  return {
    display_name: local.display_name || fromSession.display_name,
    role_title: local.role_title || fromSession.role_title,
    avatar_url: local.avatar_url !== undefined ? local.avatar_url : fromSession.avatar_url,
    avatar_initials:
      local.avatar_initials || deriveInitials(local.display_name || fromSession.display_name),
    avatar_preset_id: local.avatar_preset_id || fromSession.avatar_preset_id,
    updated_at: local.updated_at || fromSession.updated_at
  };
}

export async function saveUserProfile(
  session: any,
  input: UserProfilePreferences
): Promise<{ profile: UserProfilePreferences; syncedToCloud: boolean; cloudNote?: string }> {
  const userId = session?.user?.id;
  const nowIso = new Date().toISOString();
  const cleanName = input.display_name.trim() || buildDefaultProfileFromSession(session).display_name;
  const cleanRole = input.role_title.trim() || 'Gestor de Tráfego';
  const cleanInitials =
    (input.avatar_initials || '').trim().slice(0, 3).toUpperCase() || deriveInitials(cleanName);
  const cleanAvatarUrl = input.avatar_url?.trim() || null;

  const normalized: UserProfilePreferences = {
    display_name: cleanName,
    role_title: cleanRole,
    avatar_url: cleanAvatarUrl,
    avatar_initials: cleanInitials,
    avatar_preset_id: getAvatarPreset(input.avatar_preset_id).id,
    updated_at: nowIso
  };

  // 1. Salva instantaneamente no localStorage (0ms na próxima abertura)
  try {
    localStorage.setItem(getStorageKey(userId), JSON.stringify(normalized));
  } catch (err) {
    console.warn('Aviso ao gravar perfil no localStorage:', err);
  }

  // 2. Sincroniza na nuvem via Supabase Auth user_metadata (quando logado no Supabase)
  const isLocalOnlySession = session?.access_token === 'system_authenticated';
  if (!isLocalOnlySession) {
    try {
      // Evita payload gigante no JWT do Supabase caso o usuário cole uma data URL enorme
      const cloudAvatar =
        cleanAvatarUrl && cleanAvatarUrl.length <= 24000 ? cleanAvatarUrl : cleanAvatarUrl?.startsWith('http') ? cleanAvatarUrl : null;

      const { error } = await supabase.auth.updateUser({
        data: {
          display_name: normalized.display_name,
          role_title: normalized.role_title,
          avatar_initials: normalized.avatar_initials,
          avatar_preset_id: normalized.avatar_preset_id,
          avatar_url: cloudAvatar,
          profile_updated_at: nowIso
        }
      });

      if (!error) {
        return { profile: normalized, syncedToCloud: true };
      }
      return {
        profile: normalized,
        syncedToCloud: false,
        cloudNote: error.message
      };
    } catch (err: any) {
      return {
        profile: normalized,
        syncedToCloud: false,
        cloudNote: err?.message || 'Salvo localmente neste navegador'
      };
    }
  }

  return { profile: normalized, syncedToCloud: false };
}

export async function resetUserProfile(session: any): Promise<UserProfilePreferences> {
  const userId = session?.user?.id;
  try {
    localStorage.removeItem(getStorageKey(userId));
  } catch {}

  const isLocalOnlySession = session?.access_token === 'system_authenticated';
  if (!isLocalOnlySession) {
    try {
      await supabase.auth.updateUser({
        data: {
          display_name: null,
          role_title: null,
          avatar_initials: null,
          avatar_preset_id: null,
          avatar_url: null,
          profile_updated_at: new Date().toISOString()
        }
      });
    } catch {}
  }

  // Reconstrói o padrão puro a partir do email/role da conta
  const user = session?.user;
  const userEmail: string = user?.email || '';
  const defaultName = userEmail ? userEmail.split('@')[0] : 'Usuário';
  const isSuper = userEmail.toLowerCase().includes('viniciusmarinhods');
  const isAdmin =
    String(user?.user_metadata?.role || user?.role || 'admin').toLowerCase() === 'admin' ||
    userEmail.toLowerCase().includes('dottech.ai') ||
    isSuper;

  return {
    display_name: defaultName,
    role_title: isSuper ? 'Supervisor' : isAdmin ? 'Administrador' : 'Gestor de Tráfego',
    avatar_url: null,
    avatar_initials: deriveInitials(userEmail || defaultName),
    avatar_preset_id: 'neon'
  };
}

/**
 * Redimensiona e recorta (quadrado centralizado 160x160) qualquer foto enviada para ficar
 * nítida e super leve (~6–12 KB), compatível com localStorage e Supabase Auth user_metadata.
 */
export function compressImageFileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!file.type.startsWith('image/')) {
      reject(new Error('Selecione um arquivo de imagem válido (PNG, JPG ou WebP).'));
      return;
    }

    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Não foi possível ler o arquivo selecionado.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Formato de imagem inválido ou corrompido.'));
      img.onload = () => {
        const size = 160;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Canvas indisponível neste navegador.'));
          return;
        }

        const minSide = Math.min(img.width, img.height);
        const sx = (img.width - minSide) / 2;
        const sy = (img.height - minSide) / 2;

        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);

        // Tenta WebP primeiro (mais leve), com fallback automático para JPEG
        let dataUrl = canvas.toDataURL('image/webp', 0.82);
        if (!dataUrl.startsWith('data:image/webp') || dataUrl.length > 22000) {
          dataUrl = canvas.toDataURL('image/jpeg', 0.8);
        }
        resolve(dataUrl);
      };
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
  });
}
