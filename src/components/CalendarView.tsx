import React, { useEffect, useMemo, useState } from 'react';
import { Bell, Calendar as CalendarIcon, CheckCheck, Loader2 } from 'lucide-react';
import type { CalendarEvent, MediaItem } from '../shared/types.ts';
import { useLumina } from '../context/LuminaContext.tsx';
import { luminaApi } from '../lib/api.ts';
import { MediaImage } from './MediaImage.tsx';

interface CalendarViewProps {
  onOpenMediaId: (mediaId: string, preview?: MediaItem) => void;
}

export const CalendarView: React.FC<CalendarViewProps> = ({ onOpenMediaId }) => {
  const { notifications, markNotificationRead } = useLumina();
  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [typeFilter, setTypeFilter] = useState<'all' | 'movie' | 'series' | 'anime'>('all');
  const [tab, setTab] = useState<'calendar' | 'notifications'>('calendar');

  useEffect(() => {
    let active = true;
    setLoading(true);
    luminaApi
      .getCalendar()
      .then((res) => {
        if (active) setEvents(res.events);
      })
      .catch(() => {})
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const groupedByDate = useMemo(() => {
    const filtered = events.filter((ev) => (typeFilter === 'all' ? true : ev.mediaType === typeFilter));
    const map = new Map<string, CalendarEvent[]>();
    for (const ev of filtered) {
      const list = map.get(ev.date) || [];
      list.push(ev);
      map.set(ev.date, list);
    }
    return Array.from(map.entries()).sort((a, b) => a[0].localeCompare(b[0]));
  }, [events, typeFilter]);

  const unreadCount = notifications.filter((n) => !n.read).length;

  return (
    <div className="max-w-[1440px] mx-auto px-5 sm:px-10 py-8 space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-bold text-white tracking-tight">
            Calendário & Notificações
          </h1>
          <p className="text-sm text-[#A8ADBD] mt-1">
            Agenda oficial de estreias de filmes, novos episódios de séries e animes da temporada (TVMaze, AniList, Simkl e Trakt).
          </p>
        </div>

        <div className="flex items-center gap-2 bg-[#141821] border border-[#282E3A] p-1 rounded-xl self-start">
          <button
            type="button"
            onClick={() => setTab('calendar')}
            className={`inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-semibold cursor-pointer ${
              tab === 'calendar' ? 'bg-[#7755FF] text-white' : 'text-[#A8ADBD] hover:text-white'
            }`}
          >
            <CalendarIcon className="w-3.5 h-3.5" />
            Agenda de Lançamentos
          </button>
          <button
            type="button"
            onClick={() => setTab('notifications')}
            className={`inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-semibold cursor-pointer ${
              tab === 'notifications' ? 'bg-[#7755FF] text-white' : 'text-[#A8ADBD] hover:text-white'
            }`}
          >
            <Bell className="w-3.5 h-3.5" />
            Notificações {unreadCount > 0 ? `(${unreadCount})` : ''}
          </button>
        </div>
      </div>

      {tab === 'calendar' ? (
        <div className="space-y-6">
          <div className="flex flex-wrap items-center gap-2">
            {(
              [
                ['all', 'Todos'],
                ['movie', 'Filmes'],
                ['series', 'Séries'],
                ['anime', 'Animes'],
              ] as const
            ).map(([val, label]) => (
              <button
                key={val}
                type="button"
                onClick={() => setTypeFilter(val)}
                className={`px-3.5 py-2 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                  typeFilter === val
                    ? 'bg-[#7755FF] text-white'
                    : 'bg-[#141821] border border-[#282E3A] text-[#A8ADBD] hover:text-white'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {loading ? (
            <div className="py-12 flex items-center gap-3 text-sm text-[#A8ADBD]">
              <Loader2 className="w-5 h-5 animate-spin text-[#7755FF]" />
              Carregando grade real de episódios...
            </div>
          ) : groupedByDate.length === 0 ? (
            <div className="p-10 rounded-2xl bg-[#0D1017] border border-[#282E3A] text-center text-sm text-[#A8ADBD]">
              Nenhum lançamento encontrado para este filtro no momento.
            </div>
          ) : (
            <div className="space-y-8">
              {groupedByDate.map(([dateStr, dayEvents]) => (
                <section key={dateStr} className="space-y-3">
                  <h2 className="font-display text-base font-bold text-white border-b border-[#282E3A] pb-2 tabular-nums">
                    {dateStr} · <span className="text-[#777F91] font-normal text-xs">{dayEvents.length} exibições</span>
                  </h2>
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                    {dayEvents.map((ev) => (
                      <button
                        key={ev.id}
                        type="button"
                        onClick={() => onOpenMediaId(ev.mediaId)}
                        className="text-left p-3.5 rounded-xl bg-[#141821] border border-[#282E3A] hover:border-[#7755FF] flex items-center gap-3.5 transition-colors cursor-pointer"
                      >
                        <div className="w-14 h-20 rounded-lg overflow-hidden bg-[#07080C] shrink-0">
                          <MediaImage src={ev.posterUrl} alt={ev.title} fallbackTitle={ev.title} className="w-full h-full" />
                        </div>
                        <div className="min-w-0 flex-1 space-y-1">
                          <p className="font-display text-sm font-semibold text-white truncate">{ev.title}</p>
                          <p className="text-xs text-[#A58AFF] truncate">{ev.subtitle}</p>
                          <p className="text-[11px] text-[#777F91] tabular-nums">
                            {ev.mediaType === 'anime' ? 'Anime' : ev.mediaType === 'movie' ? 'Filme' : 'Série'}
                            {' · '}
                            {ev.providerId === 'anilist'
                              ? 'AniList'
                              : ev.providerId === 'simkl'
                                ? 'Simkl'
                                : ev.providerId === 'trakt'
                                  ? 'Trakt'
                                  : ev.providerId === 'tmdb'
                                    ? 'TMDB'
                                    : 'TVMaze'}
                            {ev.time ? ` · ${ev.time}` : ''}
                          </p>
                        </div>
                      </button>
                    ))}
                  </div>
                </section>
              ))}
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-3 max-w-3xl">
          {notifications.length === 0 ? (
            <div className="p-8 rounded-2xl bg-[#0D1017] border border-[#282E3A] text-center text-sm text-[#777F91]">
              Nenhuma notificação no momento.
            </div>
          ) : (
            notifications.map((n) => (
              <div
                key={n.id}
                className={`p-4 rounded-xl border flex items-start justify-between gap-4 ${
                  n.read ? 'bg-[#0D1017] border-[#282E3A]/60' : 'bg-[#141821] border-[#7755FF]/50'
                }`}
              >
                <div className="space-y-1">
                  <h3 className="font-display text-sm font-semibold text-white">{n.title}</h3>
                  <p className="text-xs text-[#A8ADBD] leading-relaxed">{n.body}</p>
                  <p className="text-[11px] text-[#777F91] font-mono">
                    {new Date(n.createdAtIso).toLocaleString('pt-BR')}
                  </p>
                </div>
                {!n.read && (
                  <button
                    type="button"
                    onClick={() => void markNotificationRead(n.id)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#1B202B] hover:bg-[#7755FF] text-xs text-white shrink-0 cursor-pointer"
                  >
                    <CheckCheck className="w-3.5 h-3.5" />
                    Lida
                  </button>
                )}
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
};
