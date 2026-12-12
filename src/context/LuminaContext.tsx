import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import type { MediaItem, MediaType, SourceRankingWeights, StreamingAlert } from '../shared/types.ts';
import { auth, db, handleFirestoreError, isFirebaseConfigured, OperationType, signInWithGoogle, signOutUser } from '../lib/firebase.ts';
import { luminaApi } from '../lib/api.ts';

export interface ViewerProfile {
  id: string;
  name: string;
  avatarColor: string;
  isKids: boolean;
  preferredAudio: string;
  preferredSubtitle: string;
  subtitleSize: 'sm' | 'md' | 'lg' | 'xl';
  subtitleColor: string;
  subtitleBgOpacity: number;
  preferredProvider: string;
}

export interface MediaEntryState {
  entryId: string;
  profileId: string;
  mediaKey: string;
  mediaType: MediaType;
  title: string;
  posterUrl?: string;
  year?: number;
  providerId?: string;
  inWatchlist: boolean;
  isFavorite: boolean;
  watched: boolean;
  userRating?: number;
  progressSeconds: number;
  durationSeconds: number;
  lastSeason?: number;
  lastEpisode?: number;
  updatedAtIso: string;
}

export interface PersonalLibraryConfig {
  id: string;
  name: string;
  connectorType: 'jellyfin' | 'webdav' | 'm3u' | 'direct_url' | 's3';
  serverUrl: string;
  libraryName?: string;
  enabled: boolean;
}

export interface SavedFilterPreset {
  id: string;
  name: string;
  query?: string;
  mediaType?: string;
  genre?: string;
  freeOnly: boolean;
  adFreeOnly: boolean;
  playableOnly: boolean;
  minRating?: number;
}

export interface NotificationItem {
  id: string;
  title: string;
  body: string;
  category: 'release' | 'source' | 'library' | 'system';
  read: boolean;
  mediaKey?: string;
  createdAtIso: string;
}

export interface ReminderItem {
  mediaId: string;
  title: string;
  releaseDate?: string;
  notified: boolean;
  createdAtIso: string;
}

interface LocalGuestSnapshot {
  profiles: ViewerProfile[];
  activeProfileId: string;
  entries: Record<string, MediaEntryState>;
  libraries: PersonalLibraryConfig[];
  savedFilters: SavedFilterPreset[];
  notifications: NotificationItem[];
  reminders: ReminderItem[];
  watchAlerts?: StreamingAlert[];
  region: 'BR' | 'US' | 'GLOBAL';
  releaseWindowDays: 7 | 30 | 90;
  ecoMode: boolean;
  adFreeOnly: boolean;
  tvMode: boolean;
  sourceWeights: SourceRankingWeights;
}

const LOCAL_STORAGE_KEY = 'lumina_play_guest_v1';
const ADMIN_EMAIL = 'lauansilva020@gmail.com';

const DEFAULT_WEIGHTS: SourceRankingWeights = {
  stability: 25,
  quality: 20,
  language: 20,
  speed: 15,
  subtitles: 10,
  compatibility: 10,
};

const DEFAULT_PROFILE: ViewerProfile = {
  id: 'default_profile',
  name: 'Principal',
  avatarColor: '#7755FF',
  isKids: false,
  preferredAudio: 'pt-BR',
  preferredSubtitle: 'pt-BR',
  subtitleSize: 'md',
  subtitleColor: '#FFFFFF',
  subtitleBgOpacity: 0.72,
  preferredProvider: 'auto',
};

function safeDocId(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 110);
  return cleaned.length > 0 ? cleaned : `id_${Date.now()}`;
}

function loadGuestSnapshot(): LocalGuestSnapshot {
  try {
    const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<LocalGuestSnapshot>;
      return {
        profiles: parsed.profiles && parsed.profiles.length > 0 ? parsed.profiles : [DEFAULT_PROFILE],
        activeProfileId: parsed.activeProfileId || DEFAULT_PROFILE.id,
        entries: parsed.entries || {},
        libraries: parsed.libraries || [],
        savedFilters: parsed.savedFilters || [],
        notifications: parsed.notifications || [],
        reminders: parsed.reminders || [],
        watchAlerts: parsed.watchAlerts || [],
        region: parsed.region === 'US' || parsed.region === 'GLOBAL' ? parsed.region : 'BR',
        releaseWindowDays: parsed.releaseWindowDays === 7 || parsed.releaseWindowDays === 30 ? parsed.releaseWindowDays : 90,
        ecoMode: Boolean(parsed.ecoMode),
        adFreeOnly: parsed.adFreeOnly ?? true,
        tvMode: Boolean(parsed.tvMode),
        sourceWeights: parsed.sourceWeights || DEFAULT_WEIGHTS,
      };
    }
  } catch {
    // ignore storage parse failure
  }
  return {
    profiles: [DEFAULT_PROFILE],
    activeProfileId: DEFAULT_PROFILE.id,
    entries: {},
    libraries: [],
    savedFilters: [],
    notifications: [
      {
        id: 'welcome_open',
        title: 'Bem-vindo ao LUMINA PLAY',
        body: 'Explore filmes de ficção em domínio público, séries completas, animes, trailers oficiais e lançamentos sem cadastro obrigatório.',
        category: 'system',
        read: false,
        createdAtIso: new Date().toISOString(),
      },
    ],
    reminders: [],
    watchAlerts: [],
    region: 'BR',
    releaseWindowDays: 90,
    ecoMode: false,
    adFreeOnly: true,
    tvMode: false,
    sourceWeights: DEFAULT_WEIGHTS,
  };
}

interface LuminaContextValue {
  user: User | null;
  authReady: boolean;
  isAdmin: boolean;
  syncStatus: 'guest' | 'syncing' | 'synced' | 'error';
  profiles: ViewerProfile[];
  activeProfile: ViewerProfile;
  entries: MediaEntryState[];
  personalLibraries: PersonalLibraryConfig[];
  savedFilters: SavedFilterPreset[];
  notifications: NotificationItem[];
  reminders: ReminderItem[];
  watchAlerts: StreamingAlert[];
  region: 'BR' | 'US' | 'GLOBAL';
  releaseWindowDays: 7 | 30 | 90;
  ecoMode: boolean;
  adFreeOnly: boolean;
  tvMode: boolean;
  sourceWeights: SourceRankingWeights;
  loginWithGoogle: () => Promise<void>;
  logout: () => Promise<void>;
  setActiveProfileId: (id: string) => void;
  createProfile: (input: { name: string; avatarColor: string; isKids: boolean }) => Promise<void>;
  updateActiveProfilePrefs: (patch: Partial<ViewerProfile>) => Promise<void>;
  getEntryForMedia: (mediaKey: string) => MediaEntryState | undefined;
  toggleWatchlist: (item: MediaItem) => Promise<void>;
  toggleFavorite: (item: MediaItem) => Promise<void>;
  toggleWatched: (item: MediaItem) => Promise<void>;
  rateMedia: (item: MediaItem, rating: number) => Promise<void>;
  savePlaybackProgress: (item: MediaItem, progressSeconds: number, durationSeconds: number, season?: number, episode?: number) => Promise<void>;
  addPersonalLibrary: (lib: Omit<PersonalLibraryConfig, 'id'>) => Promise<void>;
  removePersonalLibrary: (id: string) => Promise<void>;
  saveFilterPreset: (preset: Omit<SavedFilterPreset, 'id'>) => Promise<void>;
  removeFilterPreset: (id: string) => Promise<void>;
  markNotificationRead: (id: string) => Promise<void>;
  toggleReminder: (item: MediaItem) => void;
  hasReminder: (mediaId: string) => boolean;
  hasWatchAlert: (mediaId: string) => boolean;
  getWatchAlert: (mediaId: string) => StreamingAlert | undefined;
  toggleWatchAlert: (item: MediaItem) => Promise<StreamingAlert | null>;
  removeWatchAlert: (idOrMediaId: string) => Promise<void>;
  checkWatchAlertsNow: () => Promise<void>;
  setRegion: (r: 'BR' | 'US' | 'GLOBAL') => void;
  setReleaseWindowDays: (days: 7 | 30 | 90) => void;
  setEcoMode: (val: boolean) => void;
  setAdFreeOnly: (val: boolean) => void;
  setTvMode: (val: boolean) => void;
  setSourceWeights: (weights: SourceRankingWeights) => void;
  exportUserData: () => string;
}

const LuminaContext = createContext<LuminaContextValue | null>(null);

export const LuminaProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const initial = useMemo(() => loadGuestSnapshot(), []);
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [syncStatus, setSyncStatus] = useState<'guest' | 'syncing' | 'synced' | 'error'>('guest');

  const [profiles, setProfiles] = useState<ViewerProfile[]>(initial.profiles);
  const [activeProfileId, setActiveProfileIdState] = useState<string>(initial.activeProfileId);
  const [entriesMap, setEntriesMap] = useState<Record<string, MediaEntryState>>(initial.entries);
  const [personalLibraries, setPersonalLibraries] = useState<PersonalLibraryConfig[]>(initial.libraries);
  const [savedFilters, setSavedFilters] = useState<SavedFilterPreset[]>(initial.savedFilters);
  const [notifications, setNotifications] = useState<NotificationItem[]>(initial.notifications);
  const [reminders, setReminders] = useState<ReminderItem[]>(initial.reminders);
  const [watchAlerts, setWatchAlerts] = useState<StreamingAlert[]>(initial.watchAlerts || []);
  const [region, setRegionState] = useState<'BR' | 'US' | 'GLOBAL'>(initial.region);
  const [releaseWindowDays, setReleaseWindowDaysState] = useState<7 | 30 | 90>(initial.releaseWindowDays);
  const [ecoMode, setEcoModeState] = useState<boolean>(initial.ecoMode);
  const [adFreeOnly, setAdFreeOnlyState] = useState<boolean>(initial.adFreeOnly);
  const [tvMode, setTvModeState] = useState<boolean>(initial.tvMode);
  const [sourceWeights, setSourceWeightsState] = useState<SourceRankingWeights>(initial.sourceWeights);

  const lastProgressWriteRef = useRef<Record<string, number>>({});

  // Hydrate server-side alerts on mount for guest/fallback visibility
  useEffect(() => {
    void luminaApi
      .getStreamingAlerts()
      .then((res) => {
        if (res.alerts.length > 0) {
          setWatchAlerts((prev) => {
            const byMedia = new Map<string, StreamingAlert>();
            for (const al of prev) byMedia.set(al.mediaId, al);
            for (const al of res.alerts) byMedia.set(al.mediaId, al);
            return Array.from(byMedia.values());
          });
        }
      })
      .catch(() => {});
  }, []);

  // Apply eco-mode / tv-mode classes on document root
  useEffect(() => {
    document.documentElement.classList.toggle('eco-mode', ecoMode);
    document.documentElement.classList.toggle('tv-mode', tvMode);
  }, [ecoMode, tvMode]);

  // Persist guest snapshot locally whenever state changes
  useEffect(() => {
    const snap: LocalGuestSnapshot = {
      profiles,
      activeProfileId,
      entries: entriesMap,
      libraries: personalLibraries,
      savedFilters,
      notifications,
      reminders,
      watchAlerts,
      region,
      releaseWindowDays,
      ecoMode,
      adFreeOnly,
      tvMode,
      sourceWeights,
    };
    try {
      localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(snap));
    } catch {
      // ignore quota errors
    }
  }, [profiles, activeProfileId, entriesMap, personalLibraries, savedFilters, notifications, reminders, watchAlerts, region, releaseWindowDays, ecoMode, adFreeOnly, tvMode, sourceWeights]);

  // Load Firestore data on verified sign-in
  const syncCloudUser = useCallback(async (u: User) => {
    setSyncStatus('syncing');
    const uid = u.uid;
    try {
      const userRef = doc(db, 'users', uid);
      const userSnap = await getDoc(userRef);

      if (!userSnap.exists()) {
        await setDoc(userRef, {
          ownerId: uid,
          email: (u.email || 'user@luminaplay.app').slice(0, 254),
          displayName: (u.displayName || 'Cinéfilo').slice(0, 80),
          role: 'user',
          activeProfileId: DEFAULT_PROFILE.id,
          ecoMode: false,
          adFreeOnly: true,
          preferredLanguage: 'pt-BR',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        await setDoc(doc(db, 'users', uid, 'profiles', DEFAULT_PROFILE.id), {
          ownerId: uid,
          name: DEFAULT_PROFILE.name,
          avatarColor: DEFAULT_PROFILE.avatarColor,
          isKids: false,
          preferredAudio: 'pt-BR',
          preferredSubtitle: 'pt-BR',
          subtitleSize: 'md',
          subtitleColor: '#FFFFFF',
          subtitleBgOpacity: 0.72,
          preferredProvider: 'auto',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } else {
        const d = userSnap.data();
        if (typeof d.ecoMode === 'boolean') setEcoModeState(d.ecoMode);
        if (typeof d.adFreeOnly === 'boolean') setAdFreeOnlyState(d.adFreeOnly);
        if (typeof d.activeProfileId === 'string') setActiveProfileIdState(d.activeProfileId);
      }

      // Bounded queries matching firestore.rules ownerId checks
      const [profSnap, entriesSnap, libsSnap, filtersSnap, notifsSnap, alertsSnap] = await Promise.all([
        getDocs(query(collection(db, 'users', uid, 'profiles'), where('ownerId', '==', uid), limit(12))),
        getDocs(query(collection(db, 'users', uid, 'media_entries'), where('ownerId', '==', uid), limit(150))),
        getDocs(query(collection(db, 'users', uid, 'personal_libraries'), where('ownerId', '==', uid), limit(25))),
        getDocs(query(collection(db, 'users', uid, 'saved_filters'), where('ownerId', '==', uid), limit(25))),
        getDocs(query(collection(db, 'users', uid, 'notifications'), where('ownerId', '==', uid), limit(40))),
        getDocs(query(collection(db, 'users', uid, 'watch_alerts'), where('ownerId', '==', uid), limit(60))),
      ]);

      const loadedProfiles: ViewerProfile[] = profSnap.docs.map((d) => {
        const v = d.data();
        return {
          id: d.id,
          name: String(v.name || 'Principal'),
          avatarColor: String(v.avatarColor || '#7755FF'),
          isKids: Boolean(v.isKids),
          preferredAudio: String(v.preferredAudio || 'pt-BR'),
          preferredSubtitle: String(v.preferredSubtitle || 'pt-BR'),
          subtitleSize: (['sm', 'md', 'lg', 'xl'].includes(v.subtitleSize) ? v.subtitleSize : 'md') as 'sm' | 'md' | 'lg' | 'xl',
          subtitleColor: String(v.subtitleColor || '#FFFFFF'),
          subtitleBgOpacity: typeof v.subtitleBgOpacity === 'number' ? v.subtitleBgOpacity : 0.72,
          preferredProvider: String(v.preferredProvider || 'auto'),
        };
      });
      if (loadedProfiles.length > 0) setProfiles(loadedProfiles);

      const nextEntries: Record<string, MediaEntryState> = {};
      for (const d of entriesSnap.docs) {
        const v = d.data();
        nextEntries[d.id] = {
          entryId: d.id,
          profileId: String(v.profileId || DEFAULT_PROFILE.id),
          mediaKey: String(v.mediaKey),
          mediaType: v.mediaType as MediaType,
          title: String(v.title),
          posterUrl: typeof v.posterUrl === 'string' ? v.posterUrl : undefined,
          year: typeof v.year === 'number' ? v.year : undefined,
          providerId: typeof v.providerId === 'string' ? v.providerId : undefined,
          inWatchlist: Boolean(v.inWatchlist),
          isFavorite: Boolean(v.isFavorite),
          watched: Boolean(v.watched),
          userRating: typeof v.userRating === 'number' ? v.userRating : undefined,
          progressSeconds: typeof v.progressSeconds === 'number' ? v.progressSeconds : 0,
          durationSeconds: typeof v.durationSeconds === 'number' ? v.durationSeconds : 0,
          lastSeason: typeof v.lastSeason === 'number' ? v.lastSeason : undefined,
          lastEpisode: typeof v.lastEpisode === 'number' ? v.lastEpisode : undefined,
          updatedAtIso: v.updatedAt?.toDate ? v.updatedAt.toDate().toISOString() : new Date().toISOString(),
        };
      }
      setEntriesMap(nextEntries);

      setPersonalLibraries(
        libsSnap.docs.map((d) => {
          const v = d.data();
          return {
            id: d.id,
            name: String(v.name),
            connectorType: v.connectorType as PersonalLibraryConfig['connectorType'],
            serverUrl: String(v.serverUrl),
            libraryName: typeof v.libraryName === 'string' ? v.libraryName : undefined,
            enabled: Boolean(v.enabled),
          };
        }),
      );

      setSavedFilters(
        filtersSnap.docs.map((d) => {
          const v = d.data();
          return {
            id: d.id,
            name: String(v.name),
            query: typeof v.query === 'string' ? v.query : undefined,
            mediaType: typeof v.mediaType === 'string' ? v.mediaType : undefined,
            genre: typeof v.genre === 'string' ? v.genre : undefined,
            freeOnly: Boolean(v.freeOnly),
            adFreeOnly: Boolean(v.adFreeOnly),
            playableOnly: Boolean(v.playableOnly),
            minRating: typeof v.minRating === 'number' ? v.minRating : undefined,
          };
        }),
      );

      if (notifsSnap.docs.length > 0) {
        setNotifications(
          notifsSnap.docs.map((d) => {
            const v = d.data();
            return {
              id: d.id,
              title: String(v.title),
              body: String(v.body),
              category: v.category as NotificationItem['category'],
              read: Boolean(v.read),
              mediaKey: typeof v.mediaKey === 'string' ? v.mediaKey : undefined,
              createdAtIso: v.createdAt?.toDate ? v.createdAt.toDate().toISOString() : new Date().toISOString(),
            };
          }),
        );
      }

      const loadedAlerts: StreamingAlert[] = alertsSnap.docs.map((d) => {
        const v = d.data();
        const rawType = String(v.mediaType || 'movie');
        const safeType: MediaType =
          rawType === 'series' || rawType === 'anime' || rawType === 'short' ? rawType : 'movie';
        return {
          id: d.id,
          mediaId: String(v.mediaKey || d.id),
          title: String(v.title || 'Título'),
          mediaType: safeType,
          posterUrl: typeof v.posterUrl === 'string' ? v.posterUrl : undefined,
          year: typeof v.year === 'number' ? v.year : undefined,
          externalIds: {
            ...(typeof v.tmdbId === 'string' ? { tmdbId: v.tmdbId } : {}),
            ...(typeof v.imdbId === 'string' ? { imdbId: v.imdbId } : {}),
          },
          region: typeof v.region === 'string' ? v.region : 'BR',
          status: v.status === 'available' ? 'available' : 'watching',
          createdAt: v.createdAt?.toDate ? v.createdAt.toDate().toISOString() : new Date().toISOString(),
          lastCheckedAt: v.updatedAt?.toDate ? v.updatedAt.toDate().toISOString() : undefined,
        };
      });
      setWatchAlerts(loadedAlerts);

      setSyncStatus('synced');
    } catch (error) {
      setSyncStatus('error');
      handleFirestoreError(error, OperationType.GET, `users/${uid}`);
    }
  }, []);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (firebaseUser) => {
      setUser(firebaseUser);
      setAuthReady(true);
      if (firebaseUser) {
        void syncCloudUser(firebaseUser).catch(() => setSyncStatus('error'));
      } else {
        setSyncStatus('guest');
      }
    });
    return unsub;
  }, [syncCloudUser]);

  const activeProfile = useMemo(
    () => profiles.find((p) => p.id === activeProfileId) || profiles[0] || DEFAULT_PROFILE,
    [profiles, activeProfileId],
  );

  const entries = useMemo(
    () =>
      Object.values(entriesMap)
        .filter((e) => e.profileId === activeProfile.id)
        .sort((a, b) => b.updatedAtIso.localeCompare(a.updatedAtIso)),
    [entriesMap, activeProfile.id],
  );

  const isAdmin = Boolean(user?.emailVerified && user.email?.toLowerCase() === ADMIN_EMAIL);

  const loginWithGoogle = useCallback(async () => {
    await signInWithGoogle();
  }, []);

  const logout = useCallback(async () => {
    await signOutUser();
    setSyncStatus('guest');
  }, []);

  const setActiveProfileId = useCallback(
    (id: string) => {
      setActiveProfileIdState(id);
      if (user) {
        void updateDoc(doc(db, 'users', user.uid), {
          activeProfileId: id,
          updatedAt: serverTimestamp(),
        }).catch((err) => console.error('Profile switch sync failed:', err));
      }
    },
    [user],
  );

  const createProfile = useCallback(
    async (input: { name: string; avatarColor: string; isKids: boolean }) => {
      const id = safeDocId(`prof_${Date.now()}`);
      const next: ViewerProfile = {
        ...DEFAULT_PROFILE,
        id,
        name: input.name.trim().slice(0, 50) || 'Perfil',
        avatarColor: input.avatarColor,
        isKids: input.isKids,
      };
      setProfiles((prev) => [...prev, next]);
      setActiveProfileIdState(id);

      if (user) {
        const path = `users/${user.uid}/profiles/${id}`;
        try {
          await setDoc(doc(db, 'users', user.uid, 'profiles', id), {
            ownerId: user.uid,
            name: next.name,
            avatarColor: next.avatarColor,
            isKids: next.isKids,
            preferredAudio: next.preferredAudio,
            preferredSubtitle: next.preferredSubtitle,
            subtitleSize: next.subtitleSize,
            subtitleColor: next.subtitleColor,
            subtitleBgOpacity: next.subtitleBgOpacity,
            preferredProvider: next.preferredProvider,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        } catch (err) {
          handleFirestoreError(err, OperationType.CREATE, path);
        }
      }
    },
    [user],
  );

  const updateActiveProfilePrefs = useCallback(
    async (patch: Partial<ViewerProfile>) => {
      const updated = { ...activeProfile, ...patch };
      setProfiles((prev) => prev.map((p) => (p.id === activeProfile.id ? updated : p)));
      if (user) {
        const path = `users/${user.uid}/profiles/${activeProfile.id}`;
        try {
          await updateDoc(doc(db, 'users', user.uid, 'profiles', activeProfile.id), {
            name: updated.name.slice(0, 50),
            avatarColor: updated.avatarColor,
            isKids: updated.isKids,
            preferredAudio: updated.preferredAudio.slice(0, 20),
            preferredSubtitle: updated.preferredSubtitle.slice(0, 20),
            subtitleSize: updated.subtitleSize,
            subtitleColor: updated.subtitleColor.slice(0, 24),
            subtitleBgOpacity: Math.min(1, Math.max(0, updated.subtitleBgOpacity)),
            preferredProvider: updated.preferredProvider.slice(0, 64),
            updatedAt: serverTimestamp(),
          });
        } catch (err) {
          handleFirestoreError(err, OperationType.UPDATE, path);
        }
      }
    },
    [activeProfile, user],
  );

  const entryKeyFor = useCallback(
    (mediaKey: string) => safeDocId(`${activeProfile.id}_${mediaKey}`),
    [activeProfile.id],
  );

  const getEntryForMedia = useCallback(
    (mediaKey: string) => entriesMap[entryKeyFor(mediaKey)],
    [entriesMap, entryKeyFor],
  );

  const upsertMediaEntry = useCallback(
    async (item: MediaItem, patch: Partial<MediaEntryState>) => {
      const entryId = entryKeyFor(item.id);
      const existing = entriesMap[entryId];
      const next: MediaEntryState = {
        entryId,
        profileId: activeProfile.id,
        mediaKey: item.id.slice(0, 160),
        mediaType: item.mediaType,
        title: item.title.slice(0, 200),
        posterUrl: item.posterUrl?.slice(0, 512),
        year: item.year,
        providerId: item.providerId?.slice(0, 64),
        inWatchlist: existing?.inWatchlist ?? false,
        isFavorite: existing?.isFavorite ?? false,
        watched: existing?.watched ?? false,
        userRating: existing?.userRating,
        progressSeconds: existing?.progressSeconds ?? 0,
        durationSeconds: existing?.durationSeconds ?? (item.durationMinutes ? item.durationMinutes * 60 : 0),
        lastSeason: existing?.lastSeason,
        lastEpisode: existing?.lastEpisode,
        ...patch,
        updatedAtIso: new Date().toISOString(),
      };

      setEntriesMap((prev) => ({ ...prev, [entryId]: next }));

      if (user) {
        const path = `users/${user.uid}/media_entries/${entryId}`;
        const ref = doc(db, 'users', user.uid, 'media_entries', entryId);
        const optionalFields: Record<string, unknown> = {};
        if (next.posterUrl) optionalFields.posterUrl = next.posterUrl;
        if (typeof next.year === 'number' && next.year >= 1880 && next.year <= 2100) optionalFields.year = next.year;
        if (next.providerId) optionalFields.providerId = next.providerId;
        if (typeof next.userRating === 'number') optionalFields.userRating = next.userRating;
        if (typeof next.lastSeason === 'number') optionalFields.lastSeason = next.lastSeason;
        if (typeof next.lastEpisode === 'number') optionalFields.lastEpisode = next.lastEpisode;

        try {
          if (existing) {
            await updateDoc(ref, {
              title: next.title,
              inWatchlist: next.inWatchlist,
              isFavorite: next.isFavorite,
              watched: next.watched,
              progressSeconds: Math.min(86400, Math.max(0, Math.round(next.progressSeconds))),
              durationSeconds: Math.min(86400, Math.max(0, Math.round(next.durationSeconds))),
              ...optionalFields,
              updatedAt: serverTimestamp(),
            });
          } else {
            await setDoc(ref, {
              ownerId: user.uid,
              profileId: next.profileId,
              mediaKey: next.mediaKey,
              mediaType: next.mediaType,
              title: next.title,
              inWatchlist: next.inWatchlist,
              isFavorite: next.isFavorite,
              watched: next.watched,
              progressSeconds: Math.min(86400, Math.max(0, Math.round(next.progressSeconds))),
              durationSeconds: Math.min(86400, Math.max(0, Math.round(next.durationSeconds))),
              ...optionalFields,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
          }
        } catch (err) {
          handleFirestoreError(err, existing ? OperationType.UPDATE : OperationType.CREATE, path);
        }
      }
    },
    [activeProfile.id, entriesMap, entryKeyFor, user],
  );

  const toggleWatchlist = useCallback(
    async (item: MediaItem) => {
      const cur = getEntryForMedia(item.id);
      await upsertMediaEntry(item, { inWatchlist: !(cur?.inWatchlist ?? false) });
    },
    [getEntryForMedia, upsertMediaEntry],
  );

  const toggleFavorite = useCallback(
    async (item: MediaItem) => {
      const cur = getEntryForMedia(item.id);
      await upsertMediaEntry(item, { isFavorite: !(cur?.isFavorite ?? false) });
    },
    [getEntryForMedia, upsertMediaEntry],
  );

  const toggleWatched = useCallback(
    async (item: MediaItem) => {
      const cur = getEntryForMedia(item.id);
      await upsertMediaEntry(item, { watched: !(cur?.watched ?? false) });
    },
    [getEntryForMedia, upsertMediaEntry],
  );

  const rateMedia = useCallback(
    async (item: MediaItem, rating: number) => {
      const clamped = Math.min(10, Math.max(1, Math.round(rating)));
      await upsertMediaEntry(item, { userRating: clamped, watched: true });
    },
    [upsertMediaEntry],
  );

  const savePlaybackProgress = useCallback(
    async (item: MediaItem, progressSeconds: number, durationSeconds: number, season?: number, episode?: number) => {
      const now = Date.now();
      const prevTime = lastProgressWriteRef.current[item.id] || 0;
      const isComplete = durationSeconds > 30 && progressSeconds / durationSeconds >= 0.92;
      // Throttle cloud writes to >= 8s unless completing
      if (!isComplete && now - prevTime < 8000) return;
      lastProgressWriteRef.current[item.id] = now;
      await upsertMediaEntry(item, {
        progressSeconds: Math.round(progressSeconds),
        durationSeconds: Math.round(durationSeconds),
        watched: isComplete ? true : (getEntryForMedia(item.id)?.watched ?? false),
        lastSeason: season,
        lastEpisode: episode,
      });
    },
    [getEntryForMedia, upsertMediaEntry],
  );

  const addPersonalLibrary = useCallback(
    async (lib: Omit<PersonalLibraryConfig, 'id'>) => {
      const id = safeDocId(`lib_${Date.now()}`);
      const record: PersonalLibraryConfig = {
        ...lib,
        id,
        name: lib.name.trim().slice(0, 80),
        serverUrl: lib.serverUrl.trim().slice(0, 512),
        libraryName: lib.libraryName?.trim().slice(0, 80),
      };
      setPersonalLibraries((prev) => [record, ...prev]);

      if (user) {
        const path = `users/${user.uid}/personal_libraries/${id}`;
        try {
          await setDoc(doc(db, 'users', user.uid, 'personal_libraries', id), {
            ownerId: user.uid,
            name: record.name,
            connectorType: record.connectorType,
            serverUrl: record.serverUrl,
            ...(record.libraryName ? { libraryName: record.libraryName } : {}),
            enabled: record.enabled,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        } catch (err) {
          handleFirestoreError(err, OperationType.CREATE, path);
        }
      }
    },
    [user],
  );

  const removePersonalLibrary = useCallback(
    async (id: string) => {
      setPersonalLibraries((prev) => prev.filter((l) => l.id !== id));
      if (user) {
        try {
          await deleteDoc(doc(db, 'users', user.uid, 'personal_libraries', id));
        } catch (err) {
          handleFirestoreError(err, OperationType.DELETE, `users/${user.uid}/personal_libraries/${id}`);
        }
      }
    },
    [user],
  );

  const saveFilterPreset = useCallback(
    async (preset: Omit<SavedFilterPreset, 'id'>) => {
      const id = safeDocId(`flt_${Date.now()}`);
      const next: SavedFilterPreset = { ...preset, id, name: preset.name.trim().slice(0, 64) };
      setSavedFilters((prev) => [next, ...prev]);
      if (user) {
        const path = `users/${user.uid}/saved_filters/${id}`;
        try {
          await setDoc(doc(db, 'users', user.uid, 'saved_filters', id), {
            ownerId: user.uid,
            name: next.name,
            ...(next.query ? { query: next.query.slice(0, 120) } : {}),
            ...(next.mediaType ? { mediaType: next.mediaType.slice(0, 32) } : {}),
            ...(next.genre ? { genre: next.genre.slice(0, 48) } : {}),
            freeOnly: next.freeOnly,
            adFreeOnly: next.adFreeOnly,
            playableOnly: next.playableOnly,
            ...(typeof next.minRating === 'number' ? { minRating: next.minRating } : {}),
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        } catch (err) {
          handleFirestoreError(err, OperationType.CREATE, path);
        }
      }
    },
    [user],
  );

  const removeFilterPreset = useCallback(
    async (id: string) => {
      setSavedFilters((prev) => prev.filter((f) => f.id !== id));
      if (user) {
        try {
          await deleteDoc(doc(db, 'users', user.uid, 'saved_filters', id));
        } catch (err) {
          handleFirestoreError(err, OperationType.DELETE, `users/${user.uid}/saved_filters/${id}`);
        }
      }
    },
    [user],
  );

  const markNotificationRead = useCallback(
    async (id: string) => {
      setNotifications((prev) => prev.map((n) => (n.id === id ? { ...n, read: true } : n)));
      if (user && id !== 'welcome_open') {
        try {
          await updateDoc(doc(db, 'users', user.uid, 'notifications', id), {
            read: true,
            updatedAt: serverTimestamp(),
          });
        } catch {
          // ignore if local-only welcome notification
        }
      }
    },
    [user],
  );

  const toggleReminder = useCallback((item: MediaItem) => {
    setReminders((prev) => {
      const exists = prev.some((r) => r.mediaId === item.id);
      if (exists) {
        return prev.filter((r) => r.mediaId !== item.id);
      }
      return [
        {
          mediaId: item.id,
          title: item.title,
          releaseDate: item.releaseDate,
          notified: false,
          createdAtIso: new Date().toISOString(),
        },
        ...prev,
      ];
    });
  }, []);

  const hasReminder = useCallback(
    (mediaId: string) => reminders.some((r) => r.mediaId === mediaId),
    [reminders],
  );

  const getWatchAlert = useCallback(
    (mediaId: string) => watchAlerts.find((a) => a.mediaId === mediaId || a.id === safeDocId(mediaId)),
    [watchAlerts],
  );

  const hasWatchAlert = useCallback(
    (mediaId: string) => Boolean(getWatchAlert(mediaId)),
    [getWatchAlert],
  );

  const removeWatchAlert = useCallback(
    async (idOrMediaId: string) => {
      const target = watchAlerts.find((a) => a.id === idOrMediaId || a.mediaId === idOrMediaId);
      const alertDocId = safeDocId(target?.id || idOrMediaId);
      setWatchAlerts((prev) => prev.filter((a) => a.id !== idOrMediaId && a.mediaId !== idOrMediaId && a.id !== alertDocId));
      void luminaApi.deleteStreamingAlert(target?.id || idOrMediaId).catch(() => {});

      if (user && isFirebaseConfigured) {
        const path = `users/${user.uid}/watch_alerts/${alertDocId}`;
        try {
          await deleteDoc(doc(db, 'users', user.uid, 'watch_alerts', alertDocId));
        } catch (err) {
          handleFirestoreError(err, OperationType.DELETE, path);
        }
      }
    },
    [user, watchAlerts],
  );

  const toggleWatchAlert = useCallback(
    async (item: MediaItem): Promise<StreamingAlert | null> => {
      const existing = getWatchAlert(item.id);
      if (existing) {
        await removeWatchAlert(existing.id);
        return null;
      }

      const alertId = safeDocId(item.id);
      const targetRegion = (region === 'US' ? 'US' : 'BR').slice(0, 8);
      const optimistic: StreamingAlert = {
        id: alertId,
        mediaId: item.id.slice(0, 160),
        title: item.title.slice(0, 200),
        mediaType: item.mediaType,
        posterUrl: item.posterUrl?.slice(0, 512),
        year: item.year,
        externalIds: item.externalIds || {},
        region: targetRegion,
        status: 'watching',
        createdAt: new Date().toISOString(),
      };

      setWatchAlerts((prev) => [optimistic, ...prev.filter((a) => a.mediaId !== optimistic.mediaId)]);

      let finalAlert = optimistic;
      try {
        const res = await luminaApi.createStreamingAlert({
          mediaId: optimistic.mediaId,
          title: optimistic.title,
          mediaType: optimistic.mediaType,
          posterUrl: optimistic.posterUrl,
          year: optimistic.year,
          externalIds: optimistic.externalIds,
          region: targetRegion,
        });
        finalAlert = { ...res.alert, id: user && isFirebaseConfigured ? alertId : res.alert.id };
        setWatchAlerts((prev) =>
          prev.map((a) => (a.mediaId === optimistic.mediaId ? finalAlert : a)),
        );
      } catch {
        // Keep optimistic alert locally & in Firestore
      }

      if (user && isFirebaseConfigured) {
        const path = `users/${user.uid}/watch_alerts/${alertId}`;
        try {
          await setDoc(doc(db, 'users', user.uid, 'watch_alerts', alertId), {
            ownerId: user.uid,
            mediaKey: optimistic.mediaId,
            mediaType: optimistic.mediaType,
            title: optimistic.title,
            ...(optimistic.posterUrl ? { posterUrl: optimistic.posterUrl } : {}),
            ...(typeof optimistic.year === 'number' && optimistic.year >= 1880 && optimistic.year <= 2100
              ? { year: optimistic.year }
              : {}),
            ...(optimistic.externalIds?.tmdbId ? { tmdbId: String(optimistic.externalIds.tmdbId).slice(0, 32) } : {}),
            ...(optimistic.externalIds?.imdbId ? { imdbId: String(optimistic.externalIds.imdbId).slice(0, 32) } : {}),
            region: targetRegion,
            status: finalAlert.status === 'available' ? 'available' : 'watching',
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        } catch (err) {
          handleFirestoreError(err, OperationType.CREATE, path);
        }
      }

      return finalAlert;
    },
    [getWatchAlert, region, removeWatchAlert, user],
  );

  const checkWatchAlertsNow = useCallback(async () => {
    try {
      const res = await luminaApi.checkStreamingAlerts();
      const byMedia = new Map<string, StreamingAlert>();
      for (const a of watchAlerts) byMedia.set(a.mediaId, a);
      for (const updated of res.alerts) {
        const prev = byMedia.get(updated.mediaId);
        byMedia.set(updated.mediaId, {
          ...updated,
          id: prev?.id || updated.id,
        });
        if (user && isFirebaseConfigured && updated.status === 'available' && prev?.status !== 'available') {
          const alertId = safeDocId(updated.mediaId);
          void updateDoc(doc(db, 'users', user.uid, 'watch_alerts', alertId), {
            status: 'available',
            updatedAt: serverTimestamp(),
          }).catch(() => {});
        }
      }
      setWatchAlerts(Array.from(byMedia.values()));
    } catch {
      // non-fatal
    }
  }, [user, watchAlerts]);

  const setRegion = useCallback((r: 'BR' | 'US' | 'GLOBAL') => setRegionState(r), []);
  const setReleaseWindowDays = useCallback((days: 7 | 30 | 90) => setReleaseWindowDaysState(days), []);

  const setEcoMode = useCallback(
    (val: boolean) => {
      setEcoModeState(val);
      if (user) {
        void updateDoc(doc(db, 'users', user.uid), { ecoMode: val, updatedAt: serverTimestamp() }).catch(() => {});
      }
    },
    [user],
  );

  const setAdFreeOnly = useCallback(
    (val: boolean) => {
      setAdFreeOnlyState(val);
      if (user) {
        void updateDoc(doc(db, 'users', user.uid), { adFreeOnly: val, updatedAt: serverTimestamp() }).catch(() => {});
      }
    },
    [user],
  );

  const setTvMode = useCallback((val: boolean) => setTvModeState(val), []);
  const setSourceWeights = useCallback((w: SourceRankingWeights) => setSourceWeightsState(w), []);

  const exportUserData = useCallback(() => {
    return JSON.stringify(
      {
        exportedAt: new Date().toISOString(),
        mode: user ? 'cloud_synced' : 'visitor_local',
        profiles,
        entries,
        personalLibraries,
        savedFilters,
        reminders,
      },
      null,
      2,
    );
  }, [entries, personalLibraries, profiles, reminders, savedFilters, user]);

  const value: LuminaContextValue = {
    user,
    authReady,
    isAdmin,
    syncStatus,
    profiles,
    activeProfile,
    entries,
    personalLibraries,
    savedFilters,
    notifications,
    reminders,
    watchAlerts,
    region,
    releaseWindowDays,
    ecoMode,
    adFreeOnly,
    tvMode,
    sourceWeights,
    loginWithGoogle,
    logout,
    setActiveProfileId,
    createProfile,
    updateActiveProfilePrefs,
    getEntryForMedia,
    toggleWatchlist,
    toggleFavorite,
    toggleWatched,
    rateMedia,
    savePlaybackProgress,
    addPersonalLibrary,
    removePersonalLibrary,
    saveFilterPreset,
    removeFilterPreset,
    markNotificationRead,
    toggleReminder,
    hasReminder,
    hasWatchAlert,
    getWatchAlert,
    toggleWatchAlert,
    removeWatchAlert,
    checkWatchAlertsNow,
    setRegion,
    setReleaseWindowDays,
    setEcoMode,
    setAdFreeOnly,
    setTvMode,
    setSourceWeights,
    exportUserData,
  };

  return <LuminaContext.Provider value={value}>{children}</LuminaContext.Provider>;
};

export function useLumina() {
  const ctx = useContext(LuminaContext);
  if (!ctx) throw new Error('useLumina deve ser usado dentro de LuminaProvider');
  return ctx;
}
