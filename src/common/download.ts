/** Content-Disposition for a download, safe for non-ASCII names (RFC 6266). */
export function attachment(fileName: string): string {
  const base = fileName.split('/').pop() || 'video';
  const ascii = base.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(base)}`;
}
