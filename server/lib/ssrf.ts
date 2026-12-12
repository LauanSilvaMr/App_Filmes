import net from 'node:net';

const BLOCKED_HOSTS = new Set([
  'localhost',
  '127.0.0.1',
  '0.0.0.0',
  '::1',
  'metadata.google.internal',
  'metadata',
  '169.254.169.254',
]);

function isPrivateIp(host: string): boolean {
  const clean = host.replace(/^\[|\]$/g, '');
  const version = net.isIP(clean);
  if (version === 4) {
    const parts = clean.split('.').map(Number);
    if (parts[0] === 10) return true;
    if (parts[0] === 127) return true;
    if (parts[0] === 0) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return true;
  }
  if (version === 6) {
    const lower = clean.toLowerCase();
    if (lower === '::1' || lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe80')) {
      return true;
    }
  }
  return false;
}

export function validateExternalUrl(rawUrl: string): { valid: boolean; url?: URL; error?: string } {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return { valid: false, error: 'Apenas protocolos HTTP e HTTPS são permitidos.' };
    }
    const hostname = parsed.hostname.toLowerCase();
    if (
      BLOCKED_HOSTS.has(hostname) ||
      hostname.endsWith('.local') ||
      hostname.endsWith('.internal') ||
      isPrivateIp(hostname)
    ) {
      return { valid: false, error: 'Endereços locais ou redes privadas são bloqueados por proteção SSRF no servidor.' };
    }
    return { valid: true, url: parsed };
  } catch {
    return { valid: false, error: 'URL inválida.' };
  }
}

export function sanitizeText(input: unknown, maxLen = 400): string {
  if (typeof input !== 'string') return '';
  return input
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}
