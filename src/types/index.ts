/** Core types for Luke Cloud. Files are stored as Telegram documents;
 *  metadata lives in Supabase Postgres (public.vfs_nodes). */

export interface TelegramChunk {
  partIndex: number;
  messageId: number;
  chunkSize: number;
  fileId?: string;
  channelId?: string;
  /** Server HMAC signature authorizing download/delete of this chunk. */
  signature?: string;
  sha256?: string;
}

export interface TelegramRef {
  /** 2 = server Bot API chunks; absent = legacy message chunks. */
  version?: number;
  provider: 'telegram';
  channelId: string;
  originalFilename?: string;
  sha256Hash?: string | null;
  totalParts: number;
  chunks: TelegramChunk[];
  /** True for a 0-byte file: no chunks were uploaded. */
  empty?: boolean;
  createdAt?: string;
  modifiedAt?: string;
  messageId?: number;
  encryption?: import('../lib/crypto').EncryptionMeta;
  /** Node id the chunks were registered under (resume-safe). */
  nodeId?: string;
}

export interface VFSNode {
  id: string;
  name: string;
  type: 'file' | 'folder';
  path: string;
  parentId: string | null;
  children?: string[];
  size?: number;
  mimeType?: string;
  createdAt?: string;
  modifiedAt?: string;
  rawRef?: TelegramRef | any;
  telegramChannelId?: string | null;
  telegramMessageId?: number;
  parts?: TelegramChunk[];
  blocks?: TelegramChunk[];
  userId?: string;
  isShared?: boolean;
  isDeleted?: boolean;
  deletedAt?: string | null;
  trashBatch?: string | null;
  encryption?: import('../lib/crypto').EncryptionMeta | null;
}
