import { toAppError } from './errors';

export const TABLE_SIZE = 20;
export const FEED_SIZE = 10;
export interface Page<T> { rows: T[]; total: number; page: number }

type Response<T> = { data: T[] | null; count: number | null; error: { code: string } | null };
type RangeQuery<T> = { range(from: number, to: number): PromiseLike<Response<T>> };

/** PostgREST can return 416 after deleting the only row on the last page. */
export async function readPage<T>(query: RangeQuery<T>, page = 1, size = TABLE_SIZE): Promise<Page<T>> {
  const from = (page - 1) * size;
  const result = await query.range(from, from + size - 1);
  if (page > 1 && (result.error?.code === 'PGRST103' || (!result.error && !result.data?.length))) {
    const first = await readPage(query, 1, size);
    const last = Math.max(1, Math.ceil(first.total / size));
    return last === 1 ? first : readPage(query, Math.min(last, page), size);
  }
  if (result.error) throw toAppError(result.error);
  return { rows: result.data ?? [], total: result.count ?? 0, page };
}

export async function exactCount(query: PromiseLike<{ count: number | null; error: unknown }>) {
  const { count, error } = await query;
  if (error) throw toAppError(error);
  return count ?? 0;
}

/** Fetch successive batches only for operations requiring the complete result, such as report exports. */
export async function allPages<T>(fetch: (page: number, size: number) => Promise<Page<T>>) {
  const rows: T[] = [];
  const size = 200;
  for (let page = 1; ; page++) {
    const result = await fetch(page, size);
    if (result.page !== page) break;
    rows.push(...result.rows);
    if (page * size >= result.total) break;
  }
  return rows;
}

/** Quote logic-tree values separately from SQL LIKE metacharacters. */
export function containsPattern(term: string) {
  return '%' + term.replace(/[\\%_]/g, '\\$&') + '%';
}
export function textSearch(term: string, fields: string[]) {
  return fields.map(field => field + '.ilike.' + JSON.stringify(containsPattern(term)));
}
