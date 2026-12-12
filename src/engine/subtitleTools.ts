// Dual Bilingual Subtitle Parser & Local SRT/WebVTT Exporter

export interface ParsedCue {
  start: number;
  end: number;
  text: string;
}

function parseTimestamp(ts: string): number {
  const clean = ts.trim().replace(',', '.');
  const parts = clean.split(':').map(Number);
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return 0;
}

export function parseVttOrSrt(raw: string): ParsedCue[] {
  const cues: ParsedCue[] = [];
  const blocks = raw.replace(/\r+/g, '').split(/\n\n+/);
  for (const block of blocks) {
    const lines = block
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    const timeIdx = lines.findIndex((l) => l.includes('-->'));
    if (timeIdx === -1) continue;
    const [rawStart, rawEnd] = lines[timeIdx].split('-->').map((s) => s.trim().split(' ')[0]);
    const start = parseTimestamp(rawStart);
    const end = parseTimestamp(rawEnd);
    const text = lines
      .slice(timeIdx + 1)
      .join('\n')
      .replace(/<[^>]+>/g, '')
      .trim();
    if (text && end > start) {
      cues.push({ start, end, text });
    }
  }
  return cues;
}

export function findActiveCueText(cues: ParsedCue[], currentTime: number): string {
  for (let i = 0; i < cues.length; i++) {
    if (currentTime >= cues[i].start && currentTime <= cues[i].end) {
      return cues[i].text;
    }
  }
  return '';
}

function formatSrtTime(sec: number): string {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  const ms = Math.round((sec - Math.floor(sec)) * 1000);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
}

function formatVttTime(sec: number): string {
  return formatSrtTime(sec).replace(',', '.');
}

export function exportCuesToFile(cues: ParsedCue[], filenameBase: string, format: 'srt' | 'vtt'): void {
  if (cues.length === 0) return;
  let content = '';
  if (format === 'vtt') {
    content =
      'WEBVTT\n\n' +
      cues.map((c) => `${formatVttTime(c.start)} --> ${formatVttTime(c.end)}\n${c.text}`).join('\n\n');
  } else {
    content = cues
      .map((c, idx) => `${idx + 1}\n${formatSrtTime(c.start)} --> ${formatSrtTime(c.end)}\n${c.text}`)
      .join('\n\n');
  }
  const blob = new Blob([content], { type: format === 'vtt' ? 'text/vtt;charset=utf-8' : 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${filenameBase.replace(/[^a-z0-9-_]+/gi, '_')}.${format}`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
