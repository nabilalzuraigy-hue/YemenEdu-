/**
 * Shared Client-Side Image Validation & Compression Helper
 * - Strictly blocks ALL video files ("ممنوع رفع أي فيديو في التطبيق نهائياً، صور فقط")
 * - Compresses every uploaded/captured image to max 1280px dimension as JPG (quality 70%–80%)
 */

export interface CompressedImageResult {
  dataUrl: string;
  base64: string;
  mimeType: 'image/jpeg';
  width: number;
  height: number;
}

const VIDEO_EXT_RE = /\.(mp4|mov|avi|mkv|webm|3gp|m4v|flv|wmv|mpeg|mpg|ogv)$/i;

export function assertImageOnlyFile(file: File): void {
  const mime = (file.type || '').toLowerCase();
  const name = (file.name || '').toLowerCase();

  if (mime.startsWith('video/') || VIDEO_EXT_RE.test(name)) {
    throw new Error('ممنوع رفع الفيديو في التطبيق نهائياً — يُسمح برفع الصور فقط.');
  }

  if (mime && !mime.startsWith('image/')) {
    throw new Error('يُسمح برفع ملفات الصور فقط (JPG / PNG).');
  }
}

export function compressImageFile(
  file: File,
  options?: { maxDimension?: number; quality?: number; documentMode?: boolean }
): Promise<CompressedImageResult> {
  assertImageOnlyFile(file);

  const documentMode = Boolean(options?.documentMode);
  const maxDimension = Math.min(1280, Math.max(320, options?.maxDimension ?? (documentMode ? 960 : 1280)));
  const rawQuality = options?.quality ?? (documentMode ? 0.62 : 0.74);
  const quality = Math.min(0.8, Math.max(documentMode ? 0.58 : 0.7, rawQuality));

  const processLoadedImage = (
    img: HTMLImageElement,
    resolve: (val: CompressedImageResult) => void,
    reject: (reason?: unknown) => void,
    cleanup?: () => void
  ) => {
    try {
      let width = img.naturalWidth || img.width || 1280;
      let height = img.naturalHeight || img.height || 720;

      if (width > maxDimension || height > maxDimension) {
        if (width >= height) {
          height = Math.max(1, Math.round((height * maxDimension) / width));
          width = maxDimension;
        } else {
          width = Math.max(1, Math.round((width * maxDimension) / height));
          height = maxDimension;
        }
      }

      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d', documentMode ? { willReadFrequently: true } : undefined);
      if (!ctx) {
        cleanup?.();
        reject(new Error('تعذر تهيئة ضغط الصورة على هذا المتصفح.'));
        return;
      }

      // Fill white background before drawing in case source PNG/WebP has transparency
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(img, 0, 0, width, height);

      // Economic document mode: convert textbook/paper photo to crisp high-contrast grayscale (cuts JPEG size ~40% while sharpening text)
      if (documentMode) {
        try {
          const imgData = ctx.getImageData(0, 0, width, height);
          const d = imgData.data;
          for (let i = 0; i < d.length; i += 4) {
            const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
            const contrasted = Math.min(255, Math.max(0, Math.round((lum - 128) * 1.18 + 128)));
            d[i] = contrasted;
            d[i + 1] = contrasted;
            d[i + 2] = contrasted;
          }
          ctx.putImageData(imgData, 0, 0);
        } catch {
          // ignore if canvas pixel manipulation is restricted
        }
      }

      const dataUrl = canvas.toDataURL('image/jpeg', quality);
      const base64 = dataUrl.split(',')[1] || '';

      // Release canvas backing memory immediately (important on Android Chrome for 5 camera photos)
      canvas.width = 0;
      canvas.height = 0;
      cleanup?.();

      resolve({
        dataUrl,
        base64,
        mimeType: 'image/jpeg',
        width,
        height,
      });
    } catch (err) {
      cleanup?.();
      reject(err instanceof Error ? err : new Error('تعذر ضغط الصورة المختارة.'));
    }
  };

  return new Promise((resolve, reject) => {
    if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
      const objectUrl = URL.createObjectURL(file);
      const img = new Image();
      const revoke = () => {
        try {
          URL.revokeObjectURL(objectUrl);
        } catch {
          // ignore
        }
      };
      img.onload = () => processLoadedImage(img, resolve, reject, revoke);
      img.onerror = () => {
        revoke();
        // Fallback to FileReader if blob URL fails
        const reader = new FileReader();
        reader.onload = (event) => {
          const fallbackImg = new Image();
          fallbackImg.onload = () => processLoadedImage(fallbackImg, resolve, reject);
          fallbackImg.onerror = () => reject(new Error('تعذر قراءة ملف الصورة، يرجى اختيار صورة صالحة.'));
          fallbackImg.src = String(event.target?.result || '');
        };
        reader.onerror = () => reject(new Error('تعذر فتح ملف الصورة.'));
        reader.readAsDataURL(file);
      };
      img.src = objectUrl;
      return;
    }

    const reader = new FileReader();
    reader.onload = (event) => {
      const img = new Image();
      img.onload = () => processLoadedImage(img, resolve, reject);
      img.onerror = () => reject(new Error('تعذر قراءة ملف الصورة، يرجى اختيار صورة صالحة.'));
      img.src = String(event.target?.result || '');
    };
    reader.onerror = () => reject(new Error('تعذر فتح ملف الصورة.'));
    reader.readAsDataURL(file);
  });
}

export async function recompressDataUrl(
  dataUrl: string,
  maxDimension = 1024,
  quality = 0.7
): Promise<string> {
  const clampedQuality = Math.min(0.8, Math.max(0.7, quality));
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      let width = img.width;
      let height = img.height;
      if (width > maxDimension || height > maxDimension) {
        if (width >= height) {
          height = Math.max(1, Math.round((height * maxDimension) / width));
          width = maxDimension;
        } else {
          width = Math.max(1, Math.round((width * maxDimension) / height));
          height = maxDimension;
        }
      }
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        resolve(dataUrl);
        return;
      }
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(img, 0, 0, width, height);
      resolve(canvas.toDataURL('image/jpeg', clampedQuality));
    };
    img.onerror = () => resolve(dataUrl);
    img.src = dataUrl;
  });
}
