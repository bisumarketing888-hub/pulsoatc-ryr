/**
 * Client-side canvas image optimizer for GuíaBot Web.
 * - Produces a compact JPEG (max 1024px) for ultra-fast Gemini Vision OCR uploads (~80-130 KB).
 * - Produces a crisp medium JPEG (max 1440px) for preview and WhatsApp Business image dispatch.
 */
export interface PreparedGuideImage {
  ocrDataUrl: string;
  dispatchDataUrl: string;
  mimeType: string;
}

function readRawDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('No se pudo leer la imagen local.'));
    reader.readAsDataURL(file);
  });
}

function renderResizedJpeg(
  img: HTMLImageElement,
  maxDimension: number,
  quality: number
): string {
  const { naturalWidth: w, naturalHeight: h } = img;
  const scale = Math.min(1, maxDimension / Math.max(w, h, 1));
  const targetW = Math.max(1, Math.round(w * scale));
  const targetH = Math.max(1, Math.round(h * scale));

  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas 2D context unavailable');
  }
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, targetW, targetH);
  ctx.drawImage(img, 0, 0, targetW, targetH);
  return canvas.toDataURL('image/jpeg', quality);
}

export async function prepareGuideImage(file: File): Promise<PreparedGuideImage> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('No se pudo decodificar la imagen.'));
      el.src = objectUrl;
    });

    const ocrDataUrl = renderResizedJpeg(img, 1280, 0.84);
    const dispatchDataUrl = renderResizedJpeg(img, 1600, 0.88);

    return {
      ocrDataUrl,
      dispatchDataUrl,
      mimeType: 'image/jpeg',
    };
  } catch {
    const raw = await readRawDataUrl(file);
    return {
      ocrDataUrl: raw,
      dispatchDataUrl: raw,
      mimeType: file.type || 'image/jpeg',
    };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
