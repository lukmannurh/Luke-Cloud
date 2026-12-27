import { vfsSupabase } from './vfs.supabase.service';

export { TRASH_RETENTION_DAYS } from './vfs.supabase.service';
/** Virtual file system backed by Supabase Postgres with row-level security. */
export const vfsService = vfsSupabase;
