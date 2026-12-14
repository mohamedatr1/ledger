export type SearchParams = Record<string, string | string[] | undefined>;

export function one(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) return value[0];
  return value;
}

export function pageFrom(params: SearchParams): { page: number; pageSize: number } {
  const page = Math.max(1, Number(one(params.page) ?? 1) || 1);
  const pageSize = Math.min(100, Math.max(1, Number(one(params.pageSize) ?? 25) || 25));
  return { page, pageSize };
}

export function queryRecord(params: SearchParams, keys: string[]): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  for (const key of keys) {
    const value = one(params[key]);
    if (value !== undefined && value !== "") out[key] = value;
  }
  return out;
}
