import { Directory, Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { isNativeApp } from './platform';

export type SaveResult = 'saved' | 'cancelled' | 'needs-tap';

/**
 * Hands a file to the user: the share sheet where the browser supports
 * sharing files (iPhone: "Save to Files", AirDrop, Mail…), otherwise an
 * ordinary download.
 *
 * Browsers only allow sharing straight after a tap. If preparing the file took
 * long enough for that permission to lapse, this returns 'needs-tap': the
 * caller asks for one more tap (e.g. a "Save" button) and calls this again.
 *
 * Like location and storage, file saving is isolated here so a native build
 * can use the platform's own file APIs instead.
 */
export async function saveFile(file: File): Promise<SaveResult> {
  if (isNativeApp) return shareNative(file);
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      return 'saved';
    } catch (error) {
      const name = (error as { name?: string }).name;
      if (name === 'AbortError') return 'cancelled'; // User closed the share sheet.
      if (name === 'NotAllowedError') return 'needs-tap';
      // Anything else: fall back to a download below.
    }
  }
  download(file);
  return 'saved';
}

function download(file: File): void {
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = file.name;
  document.body.append(link);
  link.click();
  link.remove();
  // Give the browser time to start the download before freeing the memory.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/**
 * Native app: the in-app browser can't download or share files, so write the
 * file to the app's cache folder and open the phone's own share sheet
 * (Save to Drive / Files, email, messages…).
 */
async function shareNative(file: File): Promise<SaveResult> {
  const { uri } = await Filesystem.writeFile({
    path: file.name,
    data: await toBase64(file),
    directory: Directory.Cache,
  });
  try {
    await Share.share({ title: file.name, files: [uri] });
    return 'saved';
  } catch {
    return 'cancelled'; // The share sheet was closed without choosing anything.
  }
}

function toBase64(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    // A data URL is "data:<type>;base64,<data>"; keep only the data.
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
    reader.onerror = () => reject(reader.error ?? new Error('Could not read the file'));
    reader.readAsDataURL(file);
  });
}
