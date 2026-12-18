import sharp from 'sharp';

export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
export const MAX_IMAGE_PIXELS = 40_000_000;
export const MAX_IMAGE_DIMENSION = 12_000;
export const MAX_ANALYSIS_DIMENSION = 2560;

const MIME_FORMATS = new Map([
  ['image/jpeg', 'jpeg'],
  ['image/png', 'png'],
  ['image/webp', 'webp'],
]);

function imageError(message, status = 400) {
  const error = new Error(message);
  error.status = status;
  error.invalidImage = true;
  return error;
}

export async function prepareImageForAnalysis({ buffer, mimeType }) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw imageError('A valid image is required.');
  }

  if (buffer.length > MAX_IMAGE_BYTES) {
    throw imageError('Image must be smaller than 8 MB.', 413);
  }

  const expectedFormat = MIME_FORMATS.get(mimeType);
  if (!expectedFormat) {
    throw imageError('Only JPEG, PNG and WebP images are supported.');
  }

  try {
    const image = sharp(buffer, {
      failOn: 'error',
      limitInputPixels: MAX_IMAGE_PIXELS,
      animated: false,
    });

    const metadata = await image.metadata();

    if (metadata.format !== expectedFormat) {
      throw imageError('The image data does not match its declared format.');
    }

    const { width, height } = metadata;

    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) ||
        width < 1 || height < 1) {
      throw imageError('The image dimensions are invalid.');
    }

    if (width > MAX_IMAGE_DIMENSION || height > MAX_IMAGE_DIMENSION ||
        width * height > MAX_IMAGE_PIXELS) {
      throw imageError('The image dimensions exceed the supported limit.', 413);
    }

    if ((metadata.pages || 1) > 1) {
      throw imageError('Animated images are not supported. Please upload a still image.');
    }

    const result = await image
      .rotate()
      .resize({
        width: MAX_ANALYSIS_DIMENSION,
        height: MAX_ANALYSIS_DIMENSION,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .toBuffer({ resolveWithObject: true });

    const outputMimeType = {
      jpeg: 'image/jpeg',
      png: 'image/png',
      webp: 'image/webp',
    }[result.info.format];

    if (!outputMimeType) {
      throw imageError('The processed image format is not supported.');
    }

    return {
      buffer: result.data,
      mimeType: outputMimeType,
      width: result.info.width,
      height: result.info.height,
      originalWidth: width,
      originalHeight: height,
      format: result.info.format,
      wasResized: result.info.width !== width || result.info.height !== height,
    };
  } catch (error) {
    if (error.status) throw error;
    throw imageError('The image is invalid, corrupted, or could not be safely processed.');
  }
}
