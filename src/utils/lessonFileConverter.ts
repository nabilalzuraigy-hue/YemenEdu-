import { compressImageFile } from './imageCompression';

export const MAX_LESSON_PAGES = 5;

export interface PreparedLessonPage {
  id: string;
  base64: string;
  dataUrl: string;
  mimeType: 'image/jpeg';
  sourceLabel: string;
  extractedText?: string;
}

export interface ConvertLessonFilesResult {
  pages: PreparedLessonPage[];
  hitLimit: boolean;
  truncatedFromCount?: number;
}

const VIDEO_EXT_RE = /\.(mp4|mov|avi|mkv|webm|3gp|m4v|flv|wmv|mpeg|mpg|ogv)$/i;
const IMAGE_EXT_RE = /\.(jpe?g|png|webp|gif|bmp|heic|heif)$/i;

export function wipeLessonPagesFromMemory(pages: PreparedLessonPage[]): void {
  for (const page of pages) {
    page.base64 = '';
    page.dataUrl = '';
    if (page.extractedText) {
      page.extractedText = '';
    }
  }
}

export async function convertFilesToLessonPages(
  files: File[],
  existingCount: number
): Promise<ConvertLessonFilesResult> {
  let remainingSlots = Math.max(0, MAX_LESSON_PAGES - existingCount);
  if (remainingSlots <= 0) {
    return { pages: [], hitLimit: true };
  }

  const collected: PreparedLessonPage[] = [];
  let hitLimit = false;

  for (const file of files) {
    if (remainingSlots <= 0) {
      hitLimit = true;
      break;
    }

    const mime = (file.type || '').toLowerCase();
    const name = (file.name || '').toLowerCase();

    if (mime.startsWith('video/') || VIDEO_EXT_RE.test(name)) {
      throw new Error('ممنوع رفع الفيديو، يُسمح بالتصوير بالكاميرا فقط.');
    }

    const isImage =
      mime.startsWith('image/') ||
      IMAGE_EXT_RE.test(name) ||
      (!mime && !name.endsWith('.pdf') && !name.endsWith('.docx') && !name.endsWith('.doc'));

    if (!isImage) {
      throw new Error('يُسمح بتصوير صفحات الدرس بالكاميرا فقط (صور فقط).');
    }

    const compressed = await compressImageFile(file, {
      maxDimension: 800,
      quality: 0.62,
      documentMode: true,
    });
    collected.push({
      id: `img-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      base64: compressed.base64,
      dataUrl: compressed.dataUrl,
      mimeType: 'image/jpeg',
      sourceLabel: file.name || 'صورة درس',
    });
    remainingSlots -= 1;
  }

  if (existingCount + collected.length >= MAX_LESSON_PAGES) {
    hitLimit = true;
  }

  return {
    pages: collected,
    hitLimit,
  };
}
