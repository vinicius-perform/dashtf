import React, { useEffect, useRef, useState } from 'react';
import {
  Camera,
  Check,
  Cloud,
  Link2,
  Loader2,
  RotateCcw,
  Save,
  Sparkles,
  Trash2,
  Upload,
  User
} from 'lucide-react';
import { MetaConfig } from '../types/meta';
import {
  AVATAR_PRESETS,
  AvatarPresetId,
  compressImageFileToDataUrl,
  deriveInitials,
  getAvatarPreset,
  resetUserProfile,
  ROLE_SUGGESTIONS,
  saveUserProfile,
  UserProfilePreferences
} from '../services/userProfileService';

export interface ProfileViewProps {
  session: any;
  metaConfig: MetaConfig;
  profile: UserProfilePreferences;
  onProfileUpdated: (profile: UserProfilePreferences) => void;
}

export const ProfileView: React.FC<ProfileViewProps> = ({
  session,
  metaConfig,
  profile,
  onProfileUpdated
}) => {
  const [displayName, setDisplayName] = useState<string>(profile.display_name);
  const [roleTitle, setRoleTitle] = useState<string>(profile.role_title);
  const [avatarUrl, setAvatarUrl] = useState<string | null>(profile.avatar_url);
  const [avatarUrlInput, setAvatarUrlInput] = useState<string>(
    profile.avatar_url && profile.avatar_url.startsWith('http') ? profile.avatar_url : ''
  );
  const [avatarInitials, setAvatarInitials] = useState<string>(profile.avatar_initials);
  const [initialsTouched, setInitialsTouched] = useState<boolean>(false);
  const [avatarPresetId, setAvatarPresetId] = useState<AvatarPresetId>(profile.avatar_preset_id);

  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [isResetting, setIsResetting] = useState<boolean>(false);
  const [avatarLoadError, setAvatarLoadError] = useState<boolean>(false);
  const [feedback, setFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
    cloud?: boolean;
  } | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setDisplayName(profile.display_name);
    setRoleTitle(profile.role_title);
    setAvatarUrl(profile.avatar_url);
    setAvatarUrlInput(
      profile.avatar_url && profile.avatar_url.startsWith('http') ? profile.avatar_url : ''
    );
    setAvatarInitials(profile.avatar_initials);
    setAvatarPresetId(profile.avatar_preset_id);
    setAvatarLoadError(false);
    setInitialsTouched(false);
  }, [profile]);

  const userEmail: string = session?.user?.email || '';
  const activePreset = getAvatarPreset(avatarPresetId);
  const effectiveInitials =
    avatarInitials.trim().slice(0, 3).toUpperCase() || deriveInitials(displayName || userEmail);
  const showPhoto = Boolean(avatarUrl && !avatarLoadError);

  const handleNameChange = (nextName: string) => {
    setDisplayName(nextName);
    if (!initialsTouched) {
      setAvatarInitials(deriveInitials(nextName || userEmail));
    }
  };

  const handleFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setFeedback(null);
    try {
      const dataUrl = await compressImageFileToDataUrl(file);
      setAvatarUrl(dataUrl);
      setAvatarUrlInput('');
      setAvatarLoadError(false);
    } catch (err: any) {
      setFeedback({
        type: 'error',
        text: err?.message || 'Erro ao processar a imagem selecionada.'
      });
    }
  };

  const handleApplyUrl = () => {
    const clean = avatarUrlInput.trim();
    if (!clean) {
      setAvatarUrl(null);
      setAvatarLoadError(false);
      return;
    }
    const normalized = /^https?:\/\//i.test(clean) ? clean : `https://${clean}`;
    setAvatarUrl(normalized);
    setAvatarLoadError(false);
  };

  const handleUseFacebookAvatar = () => {
    if (!metaConfig.fbAvatarUrl) return;
    setAvatarUrl(metaConfig.fbAvatarUrl);
    setAvatarUrlInput(metaConfig.fbAvatarUrl);
    setAvatarLoadError(false);
    setFeedback(null);
  };

  const handleRemovePhoto = () => {
    setAvatarUrl(null);
    setAvatarUrlInput('');
    setAvatarLoadError(false);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSaving(true);
    setFeedback(null);

    try {
      const res = await saveUserProfile(session, {
        display_name: displayName,
        role_title: roleTitle,
        avatar_url: avatarUrl,
        avatar_initials: effectiveInitials,
        avatar_preset_id: avatarPresetId
      });
      onProfileUpdated(res.profile);
      setFeedback({
        type: 'success',
        text: res.syncedToCloud
          ? 'Perfil salvo e sincronizado na sua conta!'
          : 'Perfil salvo com sucesso neste navegador!',
        cloud: res.syncedToCloud
      });
    } catch (err: any) {
      setFeedback({
        type: 'error',
        text: err?.message || 'Não foi possível salvar o perfil.'
      });
    } finally {
      setIsSaving(false);
    }
  };

  const handleReset = async () => {
    setIsResetting(true);
    setFeedback(null);
    try {
      const restored = await resetUserProfile(session);
      onProfileUpdated(restored);
      setFeedback({
        type: 'success',
        text: 'Perfil restaurado para o padrão da conta.'
      });
    } finally {
      setIsResetting(false);
    }
  };

  return (
    <div className="max-w-3xl mx-auto p-5 sm:p-6 space-y-5 bg-white">
      {/* 1. PRÉ-VISUALIZAÇÃO AO VIVO DO CABEÇALHO */}
      <section className="rounded-2xl border border-zinc-200 bg-zinc-50/70 p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <span className="text-[10px] font-extrabold uppercase tracking-wider text-zinc-400">
              Pré-visualização no topo do dashboard
            </span>
            <p className="text-xs text-zinc-500 mt-0.5">
              É exatamente assim que seu perfil aparece no canto superior direito.
            </p>
          </div>

          <div className="inline-flex items-center gap-2.5 bg-white border border-zinc-200/90 rounded-xl px-3.5 py-2 shadow-sm">
            {showPhoto ? (
              <img
                src={avatarUrl!}
                alt={displayName}
                onError={() => setAvatarLoadError(true)}
                className="w-9 h-9 rounded-full object-cover border border-zinc-200 shadow-sm shrink-0"
              />
            ) : (
              <div
                className={`w-9 h-9 rounded-full ${activePreset.bgClass} ${activePreset.textClass} font-black flex items-center justify-center text-xs shadow-sm shrink-0`}
              >
                {effectiveInitials}
              </div>
            )}
            <div className="flex flex-col text-left">
              <span className="text-xs font-bold text-zinc-900 leading-tight">
                {displayName.trim() || 'Seu nome'}
              </span>
              <span className="text-[10px] text-zinc-500 leading-tight mt-0.5">
                {roleTitle.trim() || 'Seu cargo'}
              </span>
            </div>
          </div>
        </div>
      </section>

      <form onSubmit={handleSave} className="space-y-5">
        {/* 2. FOTO OU AVATAR PERSONALIZADO */}
        <section className="rounded-2xl border border-zinc-200 bg-white p-5 shadow-sm space-y-4">
          <div>
            <h2 className="text-sm font-extrabold text-zinc-950">Foto & Avatar</h2>
            <p className="text-xs text-zinc-500 mt-0.5">
              Envie uma foto sua ou personalize as iniciais e a cor do círculo de avatar.
            </p>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center gap-4">
            {/* Avatar grande clicável */}
            <div className="relative group shrink-0 w-20 h-20">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="w-20 h-20 rounded-full overflow-hidden focus:outline-none ring-2 ring-zinc-200 hover:ring-zinc-900 transition-all cursor-pointer relative block"
                title="Clique para enviar uma foto"
              >
                {showPhoto ? (
                  <img
                    src={avatarUrl!}
                    alt={displayName}
                    onError={() => setAvatarLoadError(true)}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <div
                    className={`w-full h-full ${activePreset.bgClass} ${activePreset.textClass} font-black flex items-center justify-center text-2xl`}
                  >
                    {effectiveInitials}
                  </div>
                )}
                <div className="absolute inset-0 bg-zinc-950/50 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                  <Camera className="w-5 h-5 text-white" />
                </div>
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                onChange={handleFileSelected}
                className="hidden"
              />
            </div>

            <div className="flex-1 space-y-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold bg-zinc-900 hover:bg-zinc-800 text-brand-neon transition-colors cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>Enviar foto</span>
                </button>

                {metaConfig.fbAvatarUrl && (
                  <button
                    type="button"
                    onClick={handleUseFacebookAvatar}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold bg-zinc-50 hover:bg-zinc-100 text-zinc-800 border border-zinc-200 transition-colors cursor-pointer"
                  >
                    <Sparkles className="w-3.5 h-3.5 text-sky-600" />
                    <span>Usar foto do Facebook</span>
                  </button>
                )}

                {avatarUrl && (
                  <button
                    type="button"
                    onClick={handleRemovePhoto}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold text-rose-600 hover:bg-rose-50 border border-rose-200/80 transition-colors cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Usar iniciais</span>
                  </button>
                )}
              </div>

              {/* Campo opcional de URL de foto */}
              <div className="flex items-center gap-2">
                <div className="relative flex-1">
                  <Link2 className="w-3.5 h-3.5 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={avatarUrlInput}
                    onChange={e => setAvatarUrlInput(e.target.value)}
                    onBlur={handleApplyUrl}
                    placeholder="Ou cole o link direto de uma imagem (https://...)"
                    className="w-full pl-8 pr-3 py-2 bg-zinc-50 border border-zinc-200 focus:border-zinc-900 focus:bg-white rounded-xl text-xs text-zinc-900 placeholder-zinc-400 outline-none transition-colors"
                  />
                </div>
                {avatarUrlInput.trim() && (
                  <button
                    type="button"
                    onClick={handleApplyUrl}
                    className="px-3 py-2 rounded-xl text-xs font-bold bg-zinc-100 hover:bg-zinc-200 text-zinc-800 transition-colors cursor-pointer shrink-0"
                  >
                    Aplicar
                  </button>
                )}
              </div>
              {avatarLoadError && (
                <p className="text-[11px] text-rose-600 font-medium">
                  Não foi possível carregar a imagem desse link. Verifique a URL ou envie um arquivo do computador.
                </p>
              )}
            </div>
          </div>

          {/* Personalização do avatar por iniciais (cor + sigla) */}
          <div className="pt-4 border-t border-zinc-100 grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-[11px] font-bold uppercase tracking-wide text-zinc-500 mb-2">
                Cor do avatar (quando sem foto)
              </label>
              <div className="flex flex-wrap items-center gap-2">
                {AVATAR_PRESETS.map(preset => {
                  const selected = avatarPresetId === preset.id;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => setAvatarPresetId(preset.id)}
                      title={preset.label}
                      className={`w-9 h-9 rounded-full ${preset.bgClass} ${preset.textClass} text-[11px] font-black flex items-center justify-center transition-all cursor-pointer ${
                        selected
                          ? `ring-2 ring-offset-2 ${preset.ringClass} scale-105`
                          : 'opacity-80 hover:opacity-100'
                      }`}
                    >
                      {selected ? <Check className="w-4 h-4" /> : effectiveInitials.slice(0, 2)}
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <label
                htmlFor="profile-initials"
                className="block text-[11px] font-bold uppercase tracking-wide text-zinc-500 mb-2"
              >
                Iniciais (até 3 letras)
              </label>
              <input
                id="profile-initials"
                type="text"
                maxLength={3}
                value={avatarInitials}
                onChange={e => {
                  setInitialsTouched(true);
                  setAvatarInitials(e.target.value.toUpperCase());
                }}
                placeholder="VI"
                className="w-28 px-3 py-2 bg-zinc-50 border border-zinc-200 focus:border-zinc-900 focus:bg-white rounded-xl text-sm font-black tracking-wider uppercase text-zinc-900 outline-none transition-colors"
              />
            </div>
          </div>
        </section>

        {/* 3. NOME DE EXIBIÇÃO & CARGO */}
        <section className="rounded-2xl border border-zinc-200 bg-white p-5 shadow-sm space-y-4">
          <div>
            <h2 className="text-sm font-extrabold text-zinc-950">Identidade & Cargo</h2>
            <p className="text-xs text-zinc-500 mt-0.5">
              Personalize o nome e o cargo exibidos no cabeçalho do DashTF.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="profile-display-name"
                className="block text-[11px] font-bold uppercase tracking-wide text-zinc-500 mb-1.5"
              >
                Nome de exibição
              </label>
              <div className="relative">
                <User className="w-3.5 h-3.5 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  id="profile-display-name"
                  type="text"
                  value={displayName}
                  onChange={e => handleNameChange(e.target.value)}
                  placeholder="Ex.: Vinicius Marinho"
                  maxLength={50}
                  className="w-full pl-8 pr-3 py-2.5 bg-zinc-50 border border-zinc-200 focus:border-zinc-900 focus:bg-white rounded-xl text-sm font-semibold text-zinc-950 placeholder-zinc-400 outline-none transition-colors"
                />
              </div>
            </div>

            <div>
              <label
                htmlFor="profile-role-title"
                className="block text-[11px] font-bold uppercase tracking-wide text-zinc-500 mb-1.5"
              >
                Cargo / Função
              </label>
              <input
                id="profile-role-title"
                type="text"
                value={roleTitle}
                onChange={e => setRoleTitle(e.target.value)}
                placeholder="Ex.: Supervisor"
                maxLength={40}
                className="w-full px-3 py-2.5 bg-zinc-50 border border-zinc-200 focus:border-zinc-900 focus:bg-white rounded-xl text-sm font-semibold text-zinc-950 placeholder-zinc-400 outline-none transition-colors"
              />
            </div>
          </div>

          {/* Sugestões rápidas de cargo */}
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[10px] font-bold uppercase text-zinc-400 mr-1">Sugestões:</span>
            {ROLE_SUGGESTIONS.map(role => (
              <button
                key={role}
                type="button"
                onClick={() => setRoleTitle(role)}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-colors cursor-pointer ${
                  roleTitle.trim().toLowerCase() === role.toLowerCase()
                    ? 'bg-zinc-900 text-brand-neon'
                    : 'bg-zinc-100 hover:bg-zinc-200 text-zinc-700'
                }`}
              >
                {role}
              </button>
            ))}
          </div>

          {userEmail && (
            <div className="pt-3 border-t border-zinc-100 flex items-center justify-between text-xs text-zinc-500">
              <span>Conta conectada</span>
              <span className="font-mono font-semibold text-zinc-700">{userEmail}</span>
            </div>
          )}
        </section>

        {/* FEEDBACK + BARRA DE AÇÕES */}
        {feedback && (
          <div
            className={`rounded-xl px-4 py-3 border text-xs font-semibold flex items-center gap-2 ${
              feedback.type === 'success'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                : 'bg-red-50 border-red-200 text-red-700'
            }`}
          >
            {feedback.type === 'success' && (
              feedback.cloud ? (
                <Cloud className="w-4 h-4 text-emerald-600 shrink-0" />
              ) : (
                <Check className="w-4 h-4 text-emerald-600 shrink-0" />
              )
            )}
            <span>{feedback.text}</span>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <button
            type="button"
            onClick={handleReset}
            disabled={isResetting || isSaving}
            className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl text-xs font-semibold bg-white hover:bg-zinc-100 text-zinc-600 hover:text-zinc-900 border border-zinc-200 transition-colors cursor-pointer disabled:opacity-50"
          >
            {isResetting ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <RotateCcw className="w-3.5 h-3.5" />
            )}
            <span>Restaurar padrão</span>
          </button>

          <button
            type="submit"
            disabled={isSaving}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl text-xs font-extrabold bg-zinc-900 hover:bg-zinc-800 text-brand-neon shadow-sm transition-colors cursor-pointer disabled:opacity-60"
          >
            {isSaving ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Save className="w-3.5 h-3.5" />
            )}
            <span>{isSaving ? 'Salvando...' : 'Salvar perfil'}</span>
          </button>
        </div>
      </form>
    </div>
  );
};
