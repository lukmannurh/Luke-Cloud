import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Moon, Sun, Monitor } from 'lucide-react';

export type Language = 'en' | 'id';
export type ThemePreference = 'system' | 'light' | 'dark';
export type ResolvedTheme = 'light' | 'dark';

const LANG_KEY = 'luke-cloud-language';
const TEXT_SIZE_KEY = 'luke-cloud-text-size';
export type TextSize = 'normal' | 'large';
const THEME_KEY = 'luke-cloud-theme';

export const translations = {
  en: {
    appName: 'Luke Cloud',
    dashboard: 'Dashboard', files: 'Files', myDrive: 'My Drive', storage: 'Storage',
    profile: 'Profile', trash: 'Trash', signOut: 'Sign out', signIn: 'Sign in',
    createAccount: 'Create account', cancel: 'Cancel', save: 'Save', saving: 'Saving...',
    delete: 'Delete', download: 'Download', upload: 'Upload', new: 'New',
    newFolder: 'New folder', uploadFiles: 'Upload files', uploadFolder: 'Upload folder',
    refresh: 'Refresh', search: 'Search', searchFiles: 'Search files', sort: 'Sort',
    alphabetical: 'Name', lastModified: 'Last modified', fileSize: 'File size',
    ascending: 'Ascending', descending: 'Descending', gridView: 'Grid view', listView: 'List view',
    openMenu: 'Open menu', close: 'Close', back: 'Back', retry: 'Retry', undo: 'Undo',
    language: 'Language', theme: 'Theme', system: 'System', light: 'Light', dark: 'Dark',
    english: 'English', indonesian: 'Bahasa Indonesia',
    checkingSession: 'Checking session...',
    storageUsed: 'Storage used', used: 'used', maxFileSize: 'Maximum 1.8 GB per file.', showMore: 'Show more', resumingUpload: 'Resuming upload',
    emptyFolder: 'This folder is empty', emptyFolderHint: 'Upload files or drag them here.',
    loadingFiles: 'Loading files', name: 'Name', size: 'Size', type: 'Type', location: 'Location',
    owner: 'Owner', me: 'Me', created: 'Created', modified: 'Modified', details: 'Details',
    rename: 'Rename', moveTo: 'Move to', makeCopy: 'Make a copy', shareLink: 'Create new share link (old link stops working)',
    copyPublicLink: 'Create new public link (old link stops working)', stopSharing: 'Stop sharing',
    publicLinkCopied: 'Public link copied. Anyone with this link can open it.',
    shareLinkFailed: 'Could not create the share link. Try again.',
    sharingStopped: 'Sharing stopped. The public link no longer works.',
    stopSharingFailed: 'Could not stop sharing. Try again.',
    copyTo: 'Copy to...', moveToTitle: 'Move to...', rootFolder: 'My Drive',
    selectFolder: 'Select a folder', noFolders: 'No folders yet.',
    preview: 'Preview', previewUnavailable: 'Preview unavailable',
    previewTypes: 'Preview is available for images, streaming video/audio, PDF, and text. Large image/PDF previews are limited to {limit}.',
    previewTooLarge: 'This file is {size}. Preview is limited to {limit} so the browser does not run out of memory. Download it instead; large downloads are streamed when the browser supports it.',
    previewFailed: 'Preview failed',
    previewFailedHint: 'The preview did not load. The file may be incomplete, or the connection dropped.',
    loadingPreview: 'Loading preview...', downloadFile: 'Download file',
    downloadQuestion: 'Download {name}?', proceed: 'Download',
    folder: 'Folder', file: 'File', filesCount: '{count} files', foldersCount: '{count} folders',
    fileFolderCount: '{files} files, {folders} folders',
    // Auth
    signInTitle: 'Sign in to Luke Cloud', createTitle: 'Create your account',
    haveAccount: 'Already have an account?', noAccount: "Don't have an account?",
    fullName: 'Full name', username: 'Username', password: 'Password',
    yourName: 'Your name', inviteCode: 'Invite code', invitePlaceholder: 'Invite code from the owner',
    inviteRequired: 'New accounts need a one-time invite code from the owner.',
    googleExistingOnly: 'New Google accounts stay pending until they enter a one-time invite code from the owner.',
    googleRejected: 'Google sign-in did not finish. Try again; new Google accounts then enter a one-time invite code to activate.',
    continueGoogle: 'Continue with Google', continueGuest: 'Continue as guest',
    orContinueWith: 'or continue with',
    privateStorageNote: 'Private storage for family and friends. Files are stored on Telegram servers.',
    tagline: 'Private file storage for family and friends. Files are stored on Telegram servers.',
    usernameTaken: 'This username is already taken. Choose another.',
    usernamePattern: 'Use letters, numbers, and underscores only.',
    accountCreated: 'Account created. Sign in with your username and password.',
    signInFailed: 'Sign-in failed. Check your username and password.',
    inviteInvalid: 'The invite code is invalid, expired, or already used. Ask the owner for a new one-time code.',
    authFailed: 'Authentication failed. Try again.',
    guestReady: 'Guest account ready', guestReadyHint: 'Copy these credentials if you need them later. The guest account still needs an invite code.',
    copyUsername: 'Copy username', copyPassword: 'Copy password',
    copied: 'Copied to clipboard.', copyFailed: 'Copy failed. Select the text and copy it manually.',
    continueDashboard: 'Continue to dashboard', activating: 'Activating...',
    downloadCredentials: 'Download credentials (.txt)',
    guestFailed: 'Could not create the guest account. Try again.',
    credentialsFileNote: 'Keep these credentials safe.',
    showPassword: 'Show password', hidePassword: 'Hide password',
    forgotPassword: 'Forgot password?', recoveryTitle: 'Reset password',
    recoveryHint: 'Enter your username, your one-time recovery code, and a new password. The code stops working after one use.',
    recoveryCode: 'Recovery code', newPassword: 'New password', confirmNewPassword: 'Repeat new password',
    resetPassword: 'Reset password', resetting: 'Resetting...',
    recoverySuccess: 'Password reset. Sign in with the new password.',
    recoveryFailed: 'Recovery failed. Check the username and code, then try again.',
    passwordTooShort: 'Password must be at least 8 characters.',
    passwordMismatch: 'The new passwords do not match.',
    backToSignIn: 'Back to sign in',
    // Profile
    displayName: 'Display name', saveName: 'Save name', nameSaved: 'Display name saved.',
    nameEmpty: 'Display name cannot be empty.', nameSaveFailed: 'Could not save the name. Try again.',
    email: 'Email', joined: 'Joined', changePassword: 'Change password',
    currentPassword: 'Current password', passwordMin: 'New password (at least 8 characters)',
    repeatNewPassword: 'Repeat new password', changing: 'Changing...',
    enterCurrentPassword: 'Enter your current password.',
    passwordMustDiffer: 'The new password must differ from the current password.',
    currentPasswordWrong: 'Current password is wrong. Password was not changed.',
    passwordChanged: 'Password changed. Use the new password next time you sign in.',
    passwordChangeFailed: 'Could not change the password. Try again.',
    googlePasswordNote: 'This account signs in with Google, so there is no Luke Cloud password to change here. Change the password in your Google account.',
    recoverySection: 'Recovery code',
    recoveryExplain: 'A recovery code resets your password without signing in. It works once. Store it somewhere safe; it is shown only once.',
    recoveryActive: 'A recovery code is active (created {date}).',
    recoveryNone: 'No recovery code yet.',
    generateRecovery: 'Generate recovery code', regenerateRecovery: 'Generate a new code',
    generating: 'Generating...', revokeRecovery: 'Revoke code', revoking: 'Revoking...',
    recoveryGenerated: 'Save this code now. It will not be shown again. Generating a new code replaces this one.',
    recoveryRevoked: 'Recovery code revoked.',
    recoveryGenerateFailed: 'Could not create a recovery code. Try again.',
    recoveryRevokeFailed: 'Could not revoke the recovery code. Try again.',
    copyCode: 'Copy code', preferences: 'Preferences',
    preferencesHint: 'Language and theme are saved on this device and in your profile.',
    // Dashboard / storage
    quickActions: 'Quick actions', sharedLinks: 'Shared links',
    sharedLinksHint: 'Files you shared', uploadFolderHint: 'Upload a whole folder',
    newFolderHint: 'Create a folder', uploadFilesHint: 'Add files to My Drive', recentlyChanged: 'Recently changed',
    noFilesYet: 'No files yet.', totalFiles: 'Total files', totalFolders: 'Total folders',
    uploadedFiles: 'Uploaded files', foldersCreated: 'Folders you created',
    storedOn: 'Stored on', notEncrypted: 'Not encrypted unless chosen at upload',
    images: 'Images', videos: 'Videos', documents: 'Documents', other: 'Other',
    largestFiles: 'Largest files', largestFilesHint: 'Your largest files.',
    transfers: 'Transfers', root: 'Root',
    storageNote: 'Files are stored on Telegram servers.',
    // Upload / download
    uploading: 'Uploading...', pending: 'Pending...', complete: 'Complete',
    uploadFailed: 'Upload failed', uploadFailedGeneric: 'Upload failed. Check your connection and try again; re-selecting the same file resumes where it stopped.', downloadFailed: 'Download failed',
    transferComplete: 'Transfer complete', transferFailed: 'Transfer failed',
    transferring: 'Transferring {name}...', fetching: 'Fetching {name}',
    downloading: 'Downloading...', activeUpload: 'Active upload',
    uploadComplete: 'Upload complete', uploadingItems: 'Uploading {count} items',
    uploadingItemsDots: 'Uploading {count} items...', maximize: 'Maximize', minimize: 'Minimize',
    dropToUpload: 'Drop files to upload', dropHint: 'Files will be uploaded to {folder}',
    uploadInProgressLeave: 'Upload in progress. Leaving will pause or cancel your upload.',
    fileTooLarge: 'File is too large: {size}. Maximum 1.8 GB per file.',
    loginRequiredUpload: 'Sign in to upload.',
    uploadPartFailed: 'Upload failed at part {part}/{total}: {error}. Check the connection and try again.',
    downloadSegmentFailed: 'Download failed (HTTP {status}).',
    missingNodeId: 'Missing file reference for download.',
    streamingDownload: 'Streaming to your device...',
    // Delete / trash
    moveToTrashTitle: 'Move to trash?',
    moveToTrashHint: '{name} will move to Trash. You can restore it for 30 days. Sharing stops immediately.',
    moveToTrash: 'Move to trash', movedToTrash: '{name} moved to Trash.',
    trashHint: 'Items are permanently deleted after 30 days. Sharing is off while an item is in Trash.',
    trashEmpty: 'Trash is empty.', restore: 'Restore', restored: '{name} restored.',
    deleteForever: 'Delete permanently', emptyTrash: 'Empty trash',
    deleteForeverTitle: 'Delete permanently?',
    deleteForeverHint: '{name} will be deleted from Telegram and cannot be restored.',
    emptyTrashTitle: 'Empty trash?',
    emptyTrashHint: 'All items in Trash will be deleted permanently. This cannot be undone.',
    deletedForever: '{name} deleted permanently.', trashEmptied: 'Trash emptied.',
    deletedOn: 'Deleted {date}', daysLeft: '{count} days left', expiresToday: 'Expires today',
    actionFailed: 'Action failed: {error}',
    createFolder: 'Create folder', folderName: 'Folder name', create: 'Create',
    signOutTitle: 'Sign out', signOutQuestion: 'Sign out of your account?',
    installApp: 'Install Luke Cloud', installHint: 'Add it to your home screen for faster access.',
    install: 'Install', dismiss: 'Dismiss',
    // Share
    sharedUnavailable: 'Unavailable',
    sharedNotFound: 'This file may have been deleted, or the link is invalid.',
    publicFolder: 'Public folder', itemsCount: '{count} item(s)',
    sharedVia: 'Shared via Luke Cloud', generatingPreview: 'Generating preview...',
    previewUseDownload: 'Use the download button to access this file.',
    downloadingChunks: 'Downloading...', downloadRetry: 'Download failed. Retry',
    // Errors from services
    unauthorizedVfs: 'Sign in to access your files.',
    parentNotFound: 'Parent folder not found.', nodeNotFound: 'Item not found.',
    rootProtected: 'The root folder cannot be changed.',
    moveIntoSelf: 'A folder cannot be moved into itself.',
    moveIntoChild: 'A folder cannot be moved into its own contents.',
    targetFolderMissing: 'Target folder not found.',
    permanentDeleteFailed: 'Permanent delete failed on the server (HTTP {status}). The item was not deleted.',
    emptyFileNote: 'Empty file (0 bytes).',
    mobileNavigation: 'Mobile navigation', dashboardShort: 'Home',
    deleteFolderTitle: 'Move folder to trash?', deleteFileTitle: 'Move file to trash?',
    deleteQuestion: '{name} will move to Trash. You can restore it for 30 days. Sharing stops immediately.',
    restoreFailed: 'Restore failed', deleteFailed: 'Delete failed',
    downloadComplete: 'Download complete',
    // Preview / activation / encryption / share (2026-12-27)
    previousFile: 'Previous file', nextFile: 'Next file',
    zoomIn: 'Zoom in', zoomOut: 'Zoom out', zoomReset: 'Reset zoom',
    page: 'Page', ofPages: 'of {count}', previousPage: 'Previous page', nextPage: 'Next page',
    previewVideoUnsupported: 'This video format cannot play in the browser. Download it to watch it.',
    previewAudioUnsupported: 'This audio format cannot play in the browser. Download it to listen.',
    previewDocument: 'Documents cannot be previewed here yet. Download the file to open it.',
    previewArchive: 'Archives cannot be previewed. Download the file to open it.',
    previewOther: 'No preview for this file type. Download the file to open it.',
    previewTextTruncated: 'Showing the first {limit} of {size}. Download the file for the full text.',
    previewStreamNote: 'Streamed from storage; the whole file is not downloaded.',
    previewEncryptedNote: 'Encrypted file. Enter the passphrase to preview or download it.',
    encrypted: 'Encrypted', encryptUpload: 'Encrypt before upload', encryptDefault: 'Encrypt uploads by default', encryptDefaultHint: 'New uploads start with encryption on. You can still turn it off for a single upload.', encryptShortHint: 'Passphrase stays on this device; a forgotten passphrase cannot be recovered.',
    encryptUploadHint: 'End-to-end: the passphrase never leaves this device. Server and Telegram only store ciphertext. File name and approximate size stay visible. If you forget the passphrase, the file cannot be recovered.',
    passphrase: 'Passphrase', passphraseConfirm: 'Repeat passphrase',
    passphraseHint: 'At least 8 characters. You will need it for every preview and download.',
    passphraseTooShort: 'Passphrase must be at least 8 characters.',
    passphraseMismatch: 'The passphrases do not match.',
    passphraseWrong: 'Wrong passphrase. The file was not opened.',
    unlock: 'Unlock', unlocking: 'Unlocking...',
    shareExpiresNote: 'Anyone with this link can open it for 30 days. Creating a new link revokes the old one.',
    shareRevokedAll: 'Sharing stopped for this item and everything inside it.',
    activationTitle: 'Activate your account',
    activationHint: 'Your Google account is signed in but not active yet. Enter the one-time invite code from the owner to activate it. Until then you cannot access any files.',
    activationButton: 'Activate account', activationWorking: 'Activating...',
    activationInvalid: 'The invite code is invalid, expired, or already used. Ask the owner for a new one.',
    activationLocked: 'Too many attempts. Wait 15 minutes, then try again.',
    activationExpired: 'This pending account expired. Sign out and sign in with Google again, then enter a new invite code.',
    activationUnverified: 'Your Google email is not verified yet. Verify it in Google, then try again.',
    activationSuccess: 'Account activated. Welcome to Luke Cloud.',
    signOutSwitchAccount: 'Sign out / switch account',
    googlePendingNote: 'New Google accounts stay pending until they enter a one-time invite code from the owner.',
    trashPreview: 'Preview', previewFromTrash: 'Preview from Trash. Sharing is off.',
    fileInfo: 'File information', encryptedShareNote: 'This shared file is encrypted. You also need the passphrase from the owner.',
    downloadEncryptedTooLargePreview: 'This encrypted file is too large to preview in the browser. Download it and enter the passphrase to decrypt it on your device.',
    // Robustness (2026-12-29)
    networkError: 'Connection problem. Check your internet and try again.',
    offlineBanner: 'You are offline. Changes will fail until the connection returns.',
    backOnline: 'Back online.',
    usernameTooShort: 'Username must be at least 3 characters.',
    passwordSpaces: 'Password cannot be only spaces.',
    passwordTooLong: 'Password is too long (maximum 72 bytes).',
    loadFailed: 'Could not load your files. Check your connection and retry.',
    folderNameInvalid: 'Folder name is not valid.',
    nameInvalid: 'Name is not valid.',
    shareLinkManual: 'Share link created. Copy it manually: {link}',
    activationNetwork: 'Connection problem while activating. Check your internet and try again; the code is not used up by a failed connection.',
    sessionSlow: 'Connection is slow. Still checking your session...',
    welcomeTitle: 'Welcome to Luke Cloud',
    welcomeHint: 'Choose how the app looks. You can change this later in Profile.',
    welcomeStart: 'Start', welcomeSkip: 'Skip',
    themePhone: 'Follow phone', textSize: 'Text size',
    textNormal: 'Normal', textLarge: 'Large',
    // Type filter + thumbnails + delete account (2026-12-29)
    filterAll: 'All', filterImage: 'Images', filterVideo: 'Videos',
    filterAudio: 'Audio', filterDocument: 'Documents', filterArchive: 'Archives',
    filterOther: 'Other', filterByType: 'Filter by type',
    noFilesOfType: 'No files of this type in this folder.',
    noFilesOfTypeHint: 'Try another type, or clear the search.',
    clearFilter: 'Show all files',
    deleteAccount: 'Delete my account',
    deleteAccountHint: 'This deletes your account and all your files forever, including files in Trash and shared links. It cannot be undone. Download anything you still need first.',
    deleteAccountAdminNote: 'Admin accounts cannot be deleted this way. Ask the owner to remove the admin role first.',
    deleteAccountConfirmLabel: 'Type your username ({username}) to confirm',
    deleteAccountPasswordLabel: 'Enter your password again',
    deleteAccountGoogleNote: 'This account signs in with Google. Type your username to confirm; there is no password to re-enter.',
    deleteAccountButton: 'Delete account forever',
    deletingAccount: 'Deleting account...',
    deleteAccountWrongUsername: 'The username does not match. Account was not deleted.',
    deleteAccountWrongPassword: 'Password is wrong. Account was not deleted.',
    deleteAccountPartial: 'Some file parts could not be deleted from storage, so your account was NOT deleted. Nothing else was removed. Try again later.',
    deleteAccountFailed: 'Account deletion failed. Your account was not deleted. Try again.',
    deleteAccountDone: 'Your account and files were deleted.',
    closeDetails: 'Close details',
    accountDisabledTitle: 'Account disabled',
    accountDisabledHint: 'This account was disabled by the owner, so it cannot be activated with an invite code. Contact the owner if you think this is a mistake.',
  },
  id: {
    appName: 'Luke Cloud',
    dashboard: 'Dasbor', files: 'File', myDrive: 'Drive Saya', storage: 'Penyimpanan',
    profile: 'Profil', trash: 'Sampah', signOut: 'Keluar', signIn: 'Masuk',
    createAccount: 'Buat akun', cancel: 'Batal', save: 'Simpan', saving: 'Menyimpan...',
    delete: 'Hapus', download: 'Unduh', upload: 'Unggah', new: 'Baru',
    newFolder: 'Folder baru', uploadFiles: 'Unggah file', uploadFolder: 'Unggah folder',
    refresh: 'Muat ulang', search: 'Cari', searchFiles: 'Cari file', sort: 'Urutkan',
    alphabetical: 'Nama', lastModified: 'Terakhir diubah', fileSize: 'Ukuran file',
    ascending: 'Naik', descending: 'Turun', gridView: 'Tampilan grid', listView: 'Tampilan daftar',
    openMenu: 'Buka menu', close: 'Tutup', back: 'Kembali', retry: 'Coba lagi', undo: 'Urungkan',
    language: 'Bahasa', theme: 'Tema', system: 'Sistem', light: 'Terang', dark: 'Gelap',
    english: 'English', indonesian: 'Bahasa Indonesia',
    checkingSession: 'Memeriksa sesi...',
    storageUsed: 'Penyimpanan terpakai', used: 'terpakai', maxFileSize: 'Maksimal 1,8 GB per file.', showMore: 'Tampilkan lebih banyak', resumingUpload: 'Melanjutkan upload',
    emptyFolder: 'Folder ini kosong', emptyFolderHint: 'Unggah file atau seret ke sini.',
    loadingFiles: 'Memuat file', name: 'Nama', size: 'Ukuran', type: 'Jenis', location: 'Lokasi',
    owner: 'Pemilik', me: 'Saya', created: 'Dibuat', modified: 'Diubah', details: 'Detail',
    rename: 'Ganti nama', moveTo: 'Pindahkan ke', makeCopy: 'Buat salinan', shareLink: 'Buat tautan berbagi baru (tautan lama mati)',
    copyPublicLink: 'Buat tautan publik baru (tautan lama mati)', stopSharing: 'Berhenti membagikan',
    publicLinkCopied: 'Tautan publik disalin. Siapa pun yang punya tautan ini bisa membukanya.',
    shareLinkFailed: 'Tautan berbagi gagal dibuat. Coba lagi.',
    sharingStopped: 'Berbagi dihentikan. Tautan publik tidak berlaku lagi.',
    stopSharingFailed: 'Gagal menghentikan berbagi. Coba lagi.',
    copyTo: 'Salin ke...', moveToTitle: 'Pindahkan ke...', rootFolder: 'Drive Saya',
    selectFolder: 'Pilih folder', noFolders: 'Belum ada folder.',
    preview: 'Pratinjau', previewUnavailable: 'Pratinjau tidak tersedia',
    previewTypes: 'Pratinjau tersedia untuk gambar, video/audio streaming, PDF, dan teks. Pratinjau gambar/PDF besar dibatasi {limit}.',
    previewTooLarge: 'File ini berukuran {size}. Pratinjau dibatasi {limit} agar browser tidak kehabisan memori. Unduh saja; unduhan besar dialirkan bila browser mendukung.',
    previewFailed: 'Pratinjau gagal',
    previewFailedHint: 'Pratinjau tidak termuat. File mungkin tidak lengkap, atau koneksi terputus.',
    loadingPreview: 'Memuat pratinjau...', downloadFile: 'Unduh file',
    downloadQuestion: 'Unduh {name}?', proceed: 'Unduh',
    folder: 'Folder', file: 'File', filesCount: '{count} file', foldersCount: '{count} folder',
    fileFolderCount: '{files} file, {folders} folder',
    signInTitle: 'Masuk ke Luke Cloud', createTitle: 'Buat akun Anda',
    haveAccount: 'Sudah punya akun?', noAccount: 'Belum punya akun?',
    fullName: 'Nama lengkap', username: 'Nama pengguna', password: 'Kata sandi',
    yourName: 'Nama Anda', inviteCode: 'Kode undangan', invitePlaceholder: 'Kode undangan dari pemilik',
    inviteRequired: 'Akun baru butuh kode undangan sekali pakai dari pemilik.',
    googleExistingOnly: 'Akun Google baru tertahan sampai memasukkan kode undangan sekali pakai dari pemilik.',
    googleRejected: 'Masuk dengan Google belum selesai. Coba lagi; akun Google baru lalu memasukkan kode undangan sekali pakai untuk aktif.',
    continueGoogle: 'Lanjutkan dengan Google', continueGuest: 'Lanjutkan sebagai tamu',
    orContinueWith: 'atau lanjutkan dengan',
    privateStorageNote: 'Penyimpanan pribadi untuk keluarga dan teman. File disimpan di server Telegram.',
    tagline: 'Penyimpanan file pribadi untuk keluarga dan teman. File disimpan di server Telegram.',
    usernameTaken: 'Nama pengguna ini sudah dipakai. Pilih yang lain.',
    usernamePattern: 'Gunakan huruf, angka, dan garis bawah saja.',
    accountCreated: 'Akun dibuat. Masuk dengan nama pengguna dan kata sandi Anda.',
    signInFailed: 'Gagal masuk. Periksa nama pengguna dan kata sandi Anda.',
    inviteInvalid: 'Kode undangan tidak valid, kedaluwarsa, atau sudah dipakai. Minta kode sekali pakai baru ke pemilik.',
    authFailed: 'Autentikasi gagal. Coba lagi.',
    guestReady: 'Akun tamu siap', guestReadyHint: 'Salin data masuk ini bila diperlukan nanti. Akun tamu tetap butuh kode undangan.',
    copyUsername: 'Salin nama pengguna', copyPassword: 'Salin kata sandi',
    copied: 'Disalin ke clipboard.', copyFailed: 'Gagal menyalin. Pilih teksnya lalu salin manual.',
    continueDashboard: 'Lanjut ke dasbor', activating: 'Mengaktifkan...',
    downloadCredentials: 'Unduh data masuk (.txt)',
    guestFailed: 'Akun tamu gagal dibuat. Coba lagi.',
    credentialsFileNote: 'Simpan data masuk ini baik-baik.',
    showPassword: 'Tampilkan kata sandi', hidePassword: 'Sembunyikan kata sandi',
    forgotPassword: 'Lupa kata sandi?', recoveryTitle: 'Atur ulang kata sandi',
    recoveryHint: 'Isi nama pengguna, kode pemulihan sekali pakai, dan kata sandi baru. Kode tidak berlaku lagi setelah dipakai.',
    recoveryCode: 'Kode pemulihan', newPassword: 'Kata sandi baru', confirmNewPassword: 'Ulangi kata sandi baru',
    resetPassword: 'Atur ulang kata sandi', resetting: 'Mengatur ulang...',
    recoverySuccess: 'Kata sandi diatur ulang. Masuk dengan kata sandi baru.',
    recoveryFailed: 'Pemulihan gagal. Periksa nama pengguna dan kode, lalu coba lagi.',
    passwordTooShort: 'Kata sandi minimal 8 karakter.',
    passwordMismatch: 'Kata sandi baru tidak sama.',
    backToSignIn: 'Kembali masuk',
    displayName: 'Nama tampilan', saveName: 'Simpan nama', nameSaved: 'Nama tampilan disimpan.',
    nameEmpty: 'Nama tampilan tidak boleh kosong.', nameSaveFailed: 'Nama gagal disimpan. Coba lagi.',
    email: 'Email', joined: 'Bergabung', changePassword: 'Ubah kata sandi',
    currentPassword: 'Kata sandi saat ini', passwordMin: 'Kata sandi baru (minimal 8 karakter)',
    repeatNewPassword: 'Ulangi kata sandi baru', changing: 'Mengubah...',
    enterCurrentPassword: 'Isi kata sandi saat ini.',
    passwordMustDiffer: 'Kata sandi baru harus berbeda dari kata sandi saat ini.',
    currentPasswordWrong: 'Kata sandi saat ini salah. Kata sandi tidak diubah.',
    passwordChanged: 'Kata sandi diubah. Pakai kata sandi baru saat masuk berikutnya.',
    passwordChangeFailed: 'Kata sandi gagal diubah. Coba lagi.',
    googlePasswordNote: 'Akun ini masuk lewat Google, jadi tidak ada kata sandi Luke Cloud yang diubah di sini. Ubah kata sandi di akun Google Anda.',
    recoverySection: 'Kode pemulihan',
    recoveryExplain: 'Kode pemulihan mengatur ulang kata sandi tanpa masuk. Kode hanya berlaku sekali. Simpan di tempat aman; kode hanya ditampilkan sekali.',
    recoveryActive: 'Kode pemulihan aktif (dibuat {date}).',
    recoveryNone: 'Belum ada kode pemulihan.',
    generateRecovery: 'Buat kode pemulihan', regenerateRecovery: 'Buat kode baru',
    generating: 'Membuat...', revokeRecovery: 'Cabut kode', revoking: 'Mencabut...',
    recoveryGenerated: 'Simpan kode ini sekarang. Kode tidak ditampilkan lagi. Membuat kode baru mengganti kode ini.',
    recoveryRevoked: 'Kode pemulihan dicabut.',
    recoveryGenerateFailed: 'Kode pemulihan gagal dibuat. Coba lagi.',
    recoveryRevokeFailed: 'Kode pemulihan gagal dicabut. Coba lagi.',
    copyCode: 'Salin kode', preferences: 'Preferensi',
    preferencesHint: 'Bahasa dan tema disimpan di perangkat ini dan di profil Anda.',
    quickActions: 'Aksi cepat', sharedLinks: 'Tautan berbagi',
    sharedLinksHint: 'File yang Anda bagikan', uploadFolderHint: 'Unggah satu folder penuh',
    newFolderHint: 'Buat folder', uploadFilesHint: 'Tambah file ke Drive Saya', recentlyChanged: 'Terbaru diubah',
    noFilesYet: 'Belum ada file.', totalFiles: 'Total file', totalFolders: 'Total folder',
    uploadedFiles: 'File terunggah', foldersCreated: 'Folder yang Anda buat',
    storedOn: 'Disimpan di', notEncrypted: 'Tidak terenkripsi kecuali dipilih saat unggah',
    images: 'Gambar', videos: 'Video', documents: 'Dokumen', other: 'Lainnya',
    largestFiles: 'File terbesar', largestFilesHint: 'File terbesar Anda.',
    transfers: 'Transfer', root: 'Utama',
    storageNote: 'File disimpan di server Telegram.',
    uploading: 'Mengunggah...', pending: 'Menunggu...', complete: 'Selesai',
    uploadFailed: 'Unggah gagal', uploadFailedGeneric: 'Unggah gagal. Periksa koneksi lalu coba lagi; memilih file yang sama akan melanjutkan dari titik berhenti.', downloadFailed: 'Unduh gagal',
    transferComplete: 'Transfer selesai', transferFailed: 'Transfer gagal',
    transferring: 'Mentransfer {name}...', fetching: 'Mengambil {name}',
    downloading: 'Mengunduh...', activeUpload: 'Unggahan aktif',
    uploadComplete: 'Unggahan selesai', uploadingItems: 'Mengunggah {count} item',
    uploadingItemsDots: 'Mengunggah {count} item...', maximize: 'Perbesar', minimize: 'Perkecil',
    dropToUpload: 'Lepaskan file untuk mengunggah', dropHint: 'File akan diunggah ke {folder}',
    uploadInProgressLeave: 'Unggahan berjalan. Keluar akan menjeda atau membatalkan unggahan Anda.',
    fileTooLarge: 'File terlalu besar: {size}. Maksimal 1,8 GB per file.',
    loginRequiredUpload: 'Masuk untuk mengunggah.',
    uploadPartFailed: 'Unggah gagal di bagian {part}/{total}: {error}. Periksa koneksi lalu coba lagi.',
    downloadSegmentFailed: 'Unduh gagal (HTTP {status}).',
    missingNodeId: 'Referensi file untuk unduhan tidak ada.',
    streamingDownload: 'Mengalirkan ke perangkat Anda...',
    moveToTrashTitle: 'Pindahkan ke Sampah?',
    moveToTrashHint: '{name} akan pindah ke Sampah. Anda bisa memulihkannya selama 30 hari. Berbagi berhenti saat itu juga.',
    moveToTrash: 'Pindahkan ke Sampah', movedToTrash: '{name} dipindah ke Sampah.',
    trashHint: 'Item dihapus permanen setelah 30 hari. Berbagi mati selama item di Sampah.',
    trashEmpty: 'Sampah kosong.', restore: 'Pulihkan', restored: '{name} dipulihkan.',
    deleteForever: 'Hapus permanen', emptyTrash: 'Kosongkan Sampah',
    deleteForeverTitle: 'Hapus permanen?',
    deleteForeverHint: '{name} akan dihapus dari Telegram dan tidak bisa dipulihkan.',
    emptyTrashTitle: 'Kosongkan Sampah?',
    emptyTrashHint: 'Semua item di Sampah akan dihapus permanen. Ini tidak bisa diurungkan.',
    deletedForever: '{name} dihapus permanen.', trashEmptied: 'Sampah dikosongkan.',
    deletedOn: 'Dihapus {date}', daysLeft: '{count} hari tersisa', expiresToday: 'Kedaluwarsa hari ini',
    actionFailed: 'Aksi gagal: {error}',
    createFolder: 'Buat folder', folderName: 'Nama folder', create: 'Buat',
    signOutTitle: 'Keluar', signOutQuestion: 'Keluar dari akun Anda?',
    installApp: 'Pasang Luke Cloud', installHint: 'Tambahkan ke layar utama agar lebih cepat dibuka.',
    install: 'Pasang', dismiss: 'Tutup',
    sharedUnavailable: 'Tidak tersedia',
    sharedNotFound: 'File ini mungkin sudah dihapus, atau tautannya tidak valid.',
    publicFolder: 'Folder publik', itemsCount: '{count} item',
    sharedVia: 'Dibagikan lewat Luke Cloud', generatingPreview: 'Membuat pratinjau...',
    previewUseDownload: 'Gunakan tombol unduh untuk membuka file ini.',
    downloadingChunks: 'Mengunduh...', downloadRetry: 'Unduh gagal. Coba lagi',
    unauthorizedVfs: 'Masuk untuk mengakses file Anda.',
    parentNotFound: 'Folder induk tidak ditemukan.', nodeNotFound: 'Item tidak ditemukan.',
    rootProtected: 'Folder utama tidak bisa diubah.',
    moveIntoSelf: 'Folder tidak bisa dipindah ke dirinya sendiri.',
    moveIntoChild: 'Folder tidak bisa dipindah ke dalam isinya sendiri.',
    targetFolderMissing: 'Folder tujuan tidak ditemukan.',
    permanentDeleteFailed: 'Hapus permanen gagal di server (HTTP {status}). Item tidak dihapus.',
    emptyFileNote: 'File kosong (0 byte).',
    mobileNavigation: 'Navigasi seluler', dashboardShort: 'Beranda',
    deleteFolderTitle: 'Pindahkan folder ke sampah?', deleteFileTitle: 'Pindahkan file ke sampah?',
    deleteQuestion: '{name} akan dipindahkan ke Sampah. Anda dapat memulihkannya selama 30 hari. Berbagi langsung berhenti.',
    restoreFailed: 'Pemulihan gagal', deleteFailed: 'Penghapusan gagal',
    downloadComplete: 'Unduhan selesai',
    previousFile: 'File sebelumnya', nextFile: 'File berikutnya',
    zoomIn: 'Perbesar', zoomOut: 'Perkecil', zoomReset: 'Atur ulang zoom',
    page: 'Halaman', ofPages: 'dari {count}', previousPage: 'Halaman sebelumnya', nextPage: 'Halaman berikutnya',
    previewVideoUnsupported: 'Format video ini tidak bisa diputar di browser. Unduh file untuk menontonnya.',
    previewAudioUnsupported: 'Format audio ini tidak bisa diputar di browser. Unduh file untuk mendengarkannya.',
    previewDocument: 'Dokumen belum bisa dipratinjau di sini. Unduh file untuk membukanya.',
    previewArchive: 'Arsip tidak bisa dipratinjau. Unduh file untuk membukanya.',
    previewOther: 'Tidak ada pratinjau untuk jenis file ini. Unduh file untuk membukanya.',
    previewTextTruncated: 'Menampilkan {limit} pertama dari {size}. Unduh file untuk teks lengkapnya.',
    previewStreamNote: 'Dialirkan dari penyimpanan; file utuh tidak diunduh.',
    previewEncryptedNote: 'File terenkripsi. Masukkan passphrase untuk pratinjau atau unduh.',
    encrypted: 'Terenkripsi', encryptUpload: 'Enkripsi sebelum unggah', encryptDefault: 'Enkripsi unggahan secara bawaan', encryptDefaultHint: 'Unggahan baru mulai dengan enkripsi aktif. Tetap bisa dimatikan untuk satu unggahan.', encryptShortHint: 'Passphrase tetap di perangkat ini; passphrase yang lupa tidak bisa dipulihkan.',
    encryptUploadHint: 'End-to-end: passphrase tidak pernah keluar dari perangkat ini. Server dan Telegram hanya menyimpan ciphertext. Nama file dan perkiraan ukuran tetap terlihat. Bila passphrase lupa, file tidak bisa dipulihkan.',
    passphrase: 'Passphrase', passphraseConfirm: 'Ulangi passphrase',
    passphraseHint: 'Minimal 8 karakter. Passphrase diperlukan untuk setiap pratinjau dan unduhan.',
    passphraseTooShort: 'Passphrase minimal 8 karakter.',
    passphraseMismatch: 'Passphrase tidak sama.',
    passphraseWrong: 'Passphrase salah. File tidak dibuka.',
    unlock: 'Buka kunci', unlocking: 'Membuka...',
    shareExpiresNote: 'Siapa pun yang punya tautan ini bisa membukanya selama 30 hari. Membuat tautan baru mencabut tautan lama.',
    shareRevokedAll: 'Berbagi dihentikan untuk item ini dan semua isinya.',
    activationTitle: 'Aktifkan akun Anda',
    activationHint: 'Akun Google Anda sudah masuk tetapi belum aktif. Masukkan kode undangan sekali pakai dari pemilik untuk mengaktifkannya. Sebelum aktif, Anda tidak bisa mengakses file apa pun.',
    activationButton: 'Aktifkan akun', activationWorking: 'Mengaktifkan...',
    activationInvalid: 'Kode undangan tidak valid, kedaluwarsa, atau sudah dipakai. Minta kode baru ke pemilik.',
    activationLocked: 'Terlalu banyak percobaan. Tunggu 15 menit, lalu coba lagi.',
    activationExpired: 'Akun tertahan ini kedaluwarsa. Keluar lalu masuk lagi dengan Google, kemudian masukkan kode undangan baru.',
    activationUnverified: 'Email Google Anda belum terverifikasi. Verifikasi di Google, lalu coba lagi.',
    activationSuccess: 'Akun aktif. Selamat datang di Luke Cloud.',
    signOutSwitchAccount: 'Keluar / ganti akun',
    googlePendingNote: 'Akun Google baru tertahan sampai memasukkan kode undangan sekali pakai dari pemilik.',
    trashPreview: 'Pratinjau', previewFromTrash: 'Pratinjau dari Sampah. Berbagi mati.',
    fileInfo: 'Informasi file', encryptedShareNote: 'File berbagi ini terenkripsi. Anda juga butuh passphrase dari pemilik.',
    downloadEncryptedTooLargePreview: 'File terenkripsi ini terlalu besar untuk pratinjau di browser. Unduh file lalu masukkan passphrase untuk mendekripsinya di perangkat Anda.',
    // Robustness (2026-12-29)
    networkError: 'Koneksi bermasalah. Periksa internet Anda lalu coba lagi.',
    offlineBanner: 'Anda sedang offline. Perubahan akan gagal sampai koneksi kembali.',
    backOnline: 'Koneksi kembali.',
    usernameTooShort: 'Username minimal 3 karakter.',
    passwordSpaces: 'Password tidak boleh hanya spasi.',
    passwordTooLong: 'Password terlalu panjang (maksimal 72 byte).',
    loadFailed: 'File tidak bisa dimuat. Periksa koneksi lalu coba lagi.',
    folderNameInvalid: 'Nama folder tidak valid.',
    nameInvalid: 'Nama tidak valid.',
    shareLinkManual: 'Tautan berbagi dibuat. Salin manual: {link}',
    activationNetwork: 'Koneksi bermasalah saat aktivasi. Periksa internet lalu coba lagi; kode tidak hangus karena koneksi gagal.',
    sessionSlow: 'Koneksi lambat. Sesi masih diperiksa...',
    welcomeTitle: 'Selamat datang di Luke Cloud',
    welcomeHint: 'Pilih tampilan aplikasi. Bisa diubah lagi nanti di Profil.',
    welcomeStart: 'Mulai', welcomeSkip: 'Lewati',
    themePhone: 'Ikuti HP', textSize: 'Ukuran teks',
    textNormal: 'Normal', textLarge: 'Besar',
    filterAll: 'Semua', filterImage: 'Gambar', filterVideo: 'Video',
    filterAudio: 'Audio', filterDocument: 'Dokumen', filterArchive: 'Arsip',
    filterOther: 'Lainnya', filterByType: 'Saring menurut jenis',
    noFilesOfType: 'Tidak ada file jenis ini di folder ini.',
    noFilesOfTypeHint: 'Coba jenis lain, atau hapus pencarian.',
    clearFilter: 'Tampilkan semua file',
    deleteAccount: 'Hapus akun saya',
    deleteAccountHint: 'Ini menghapus akun dan semua file Anda selamanya, termasuk file di Sampah dan tautan berbagi. Tidak bisa diurungkan. Unduh dulu file yang masih diperlukan.',
    deleteAccountAdminNote: 'Akun admin tidak bisa dihapus lewat cara ini. Minta pemilik mencabut peran admin dulu.',
    deleteAccountConfirmLabel: 'Ketik nama pengguna Anda ({username}) untuk konfirmasi',
    deleteAccountPasswordLabel: 'Masukkan kata sandi Anda lagi',
    deleteAccountGoogleNote: 'Akun ini masuk lewat Google. Ketik nama pengguna untuk konfirmasi; tidak ada kata sandi yang dimasukkan lagi.',
    deleteAccountButton: 'Hapus akun selamanya',
    deletingAccount: 'Menghapus akun...',
    deleteAccountWrongUsername: 'Nama pengguna tidak sama. Akun tidak dihapus.',
    deleteAccountWrongPassword: 'Kata sandi salah. Akun tidak dihapus.',
    deleteAccountPartial: 'Sebagian file gagal dihapus dari penyimpanan, jadi akun Anda TIDAK dihapus. Tidak ada yang lain yang terhapus. Coba lagi nanti.',
    deleteAccountFailed: 'Hapus akun gagal. Akun Anda tidak dihapus. Coba lagi.',
    deleteAccountDone: 'Akun dan file Anda sudah dihapus.',
    closeDetails: 'Tutup detail',
    accountDisabledTitle: 'Akun dinonaktifkan',
    accountDisabledHint: 'Akun ini dinonaktifkan oleh pemilik, jadi tidak bisa diaktifkan dengan kode undangan. Hubungi pemilik bila ini keliru.',
  },
} as const;

export type TranslationKey = keyof typeof translations.en;

export function currentLanguage(): Language {
  try {
    const stored = localStorage.getItem(LANG_KEY);
    if (stored === 'en' || stored === 'id') return stored;
  } catch { /* ignore */ }
  return typeof navigator !== 'undefined' && navigator.language?.toLowerCase().startsWith('id') ? 'id' : 'en';
}

export function translate(lang: Language, key: TranslationKey, vars?: Record<string, string | number>): string {
  let text: string = translations[lang][key] || translations.en[key] || key;
  if (vars) {
    for (const [name, value] of Object.entries(vars)) {
      text = text.split(`{${name}}`).join(String(value));
    }
  }
  return text;
}

/** For service-layer errors outside React. */
export function tOutside(key: TranslationKey, vars?: Record<string, string | number>): string {
  return translate(currentLanguage(), key, vars);
}

export function formatSize(bytes: number | string | undefined | null, lang: Language): string {
  const value = Number(bytes);
  if (!value || Number.isNaN(value)) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(Math.floor(Math.log(value) / Math.log(1024)), units.length - 1);
  const amount = value / Math.pow(1024, i);
  const formatted = new Intl.NumberFormat(lang === 'id' ? 'id-ID' : 'en-US', {
    maximumFractionDigits: amount >= 100 ? 0 : 2,
  }).format(amount);
  return `${formatted} ${units[i]}`;
}

export function formatDate(value: string | number | Date | undefined | null, lang: Language): string {
  if (!value) return '-';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '-';
  return date.toLocaleDateString(lang === 'id' ? 'id-ID' : 'en-US', {
    day: 'numeric', month: 'long', year: 'numeric',
  });
}

export function formatDateShort(value: string | number | Date | undefined | null, lang: Language): string {
  if (!value) return '-';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '-';
  return date.toLocaleDateString(lang === 'id' ? 'id-ID' : 'en-US');
}

function storedTheme(): ThemePreference {
  try {
    const value = localStorage.getItem(THEME_KEY);
    if (value === 'light' || value === 'dark' || value === 'system') return value;
  } catch { /* ignore */ }
  return 'system';
}

function applyTheme(resolved: ResolvedTheme) {
  document.documentElement.dataset.theme = resolved;
  document.documentElement.style.colorScheme = resolved;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', resolved === 'light' ? '#f6f7fb' : '#0a0a1a');
}

interface PreferencesValue {
  textSize: TextSize;
  setTextSize: (size: TextSize) => void;
  language: Language;
  setLanguage: (lang: Language) => void;
  themePreference: ThemePreference;
  setThemePreference: (pref: ThemePreference) => void;
  resolvedTheme: ResolvedTheme;
  t: (key: TranslationKey, vars?: Record<string, string | number>) => string;
  formatSize: (bytes: number | string | undefined | null) => string;
  formatDate: (value: string | number | Date | undefined | null) => string;
  formatDateShort: (value: string | number | Date | undefined | null) => string;
}

const PreferencesContext = createContext<PreferencesValue | null>(null);

export function PreferencesProvider({ children }: { children: ReactNode }) {
  const [language, setLanguageState] = useState<Language>(() => currentLanguage());
  const [textSize, setTextSizeState] = useState<TextSize>(() => {
    try { return localStorage.getItem(TEXT_SIZE_KEY) === 'large' ? 'large' : 'normal'; }
    catch { return 'normal'; }
  });
  useEffect(() => {
    document.documentElement.style.fontSize = textSize === 'large' ? '18px' : '16px';
  }, [textSize]);
  const [themePreference, setThemePreferenceState] = useState<ThemePreference>(() => storedTheme());
  const [systemLight, setSystemLight] = useState<boolean>(
    () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-color-scheme: light)').matches,
  );

  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: light)');
    const onChange = (event: MediaQueryListEvent) => setSystemLight(event.matches);
    media.addEventListener?.('change', onChange);
    return () => media.removeEventListener?.('change', onChange);
  }, []);

  const resolvedTheme: ResolvedTheme =
    themePreference === 'system' ? (systemLight ? 'light' : 'dark') : themePreference;

  useEffect(() => { applyTheme(resolvedTheme); }, [resolvedTheme]);
  useEffect(() => { document.documentElement.lang = language === 'id' ? 'id' : 'en'; }, [language]);

  const value = useMemo<PreferencesValue>(() => ({
    textSize,
    setTextSize: (size) => {
      setTextSizeState(size);
      try { localStorage.setItem(TEXT_SIZE_KEY, size); } catch { /* ignore */ }
    },
    language,
    setLanguage: (lang) => {
      setLanguageState(lang);
      try { localStorage.setItem(LANG_KEY, lang); } catch { /* ignore */ }
    },
    themePreference,
    setThemePreference: (pref) => {
      setThemePreferenceState(pref);
      try { localStorage.setItem(THEME_KEY, pref); } catch { /* ignore */ }
    },
    resolvedTheme,
    t: (key, vars) => translate(language, key, vars),
    formatSize: (bytes) => formatSize(bytes, language),
    formatDate: (date) => formatDate(date, language),
    formatDateShort: (date) => formatDateShort(date, language),
  }), [language, themePreference, resolvedTheme, textSize]);

  return <PreferencesContext.Provider value={value}>{children}</PreferencesContext.Provider>;
}

export function usePreferences(): PreferencesValue {
  const value = useContext(PreferencesContext);
  if (!value) throw new Error('usePreferences must be used inside PreferencesProvider');
  return value;
}

const segmentedButton = (active: boolean) =>
  `min-h-[40px] px-3 py-1.5 rounded-lg text-sm font-medium transition-colors focus:outline-none focus:ring-2 focus:ring-indigo-500 ${
    active ? 'bg-indigo-600 text-white' : 'text-zinc-400 hover:text-zinc-100 hover:bg-surface-3/40'
  }`;

export function LanguageToggle({ compact = false }: { compact?: boolean }) {
  const { language, setLanguage, t } = usePreferences();
  return (
    <div className="flex items-center gap-1 rounded-xl border border-border-subtle/60 bg-surface-2 p-1" role="group" aria-label={t('language')}>
      <button type="button" className={segmentedButton(language === 'id')} onClick={() => setLanguage('id')} aria-pressed={language === 'id'}>
        {compact ? 'ID' : 'Bahasa Indonesia'}
      </button>
      <button type="button" className={segmentedButton(language === 'en')} onClick={() => setLanguage('en')} aria-pressed={language === 'en'}>
        {compact ? 'EN' : 'English'}
      </button>
    </div>
  );
}

export function ThemeToggle({ compact = false }: { compact?: boolean }) {
  const { themePreference, setThemePreference, resolvedTheme, t } = usePreferences();
  if (compact) {
    const next = resolvedTheme === 'dark' ? 'light' : 'dark';
    return (
      <button
        type="button"
        onClick={() => setThemePreference(next)}
        aria-label={`${t('theme')}: ${t(resolvedTheme)}`}
        title={`${t('theme')}: ${t(resolvedTheme)}`}
        className="grid size-11 place-items-center rounded-xl border border-border-subtle/60 bg-surface-2 text-zinc-300 hover:text-zinc-100 transition-colors focus:outline-none focus:ring-2 focus:ring-indigo-500"
      >
        {resolvedTheme === 'dark' ? <Sun className="w-5 h-5" /> : <Moon className="w-5 h-5" />}
      </button>
    );
  }
  const options: Array<{ value: ThemePreference; icon: typeof Sun; label: TranslationKey }> = [
    { value: 'system', icon: Monitor, label: 'system' },
    { value: 'light', icon: Sun, label: 'light' },
    { value: 'dark', icon: Moon, label: 'dark' },
  ];
  return (
    <div className="flex flex-wrap items-center gap-1 rounded-xl border border-border-subtle/60 bg-surface-2 p-1" role="group" aria-label={t('theme')}>
      {options.map(({ value, icon: Icon, label }) => (
        <button
          key={value}
          type="button"
          className={`${segmentedButton(themePreference === value)} flex items-center gap-1.5`}
          onClick={() => setThemePreference(value)}
          aria-pressed={themePreference === value}
        >
          <Icon className="w-4 h-4" /> {t(label)}
        </button>
      ))}
    </div>
  );
}


export function TextSizeToggle() {
  const { textSize, setTextSize, t } = usePreferences();
  return (
    <div className="flex items-center gap-1 rounded-xl border border-border-subtle/60 bg-surface-2 p-1" role="group" aria-label={t('textSize')}>
      <button type="button" className={segmentedButton(textSize === 'normal')} onClick={() => setTextSize('normal')} aria-pressed={textSize === 'normal'}>
        {t('textNormal')}
      </button>
      <button type="button" className={segmentedButton(textSize === 'large')} onClick={() => setTextSize('large')} aria-pressed={textSize === 'large'}>
        <span className="text-base">{t('textLarge')}</span>
      </button>
    </div>
  );
}
