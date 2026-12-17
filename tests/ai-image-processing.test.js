import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import {
  prepareImageForAnalysis,
  MAX_ANALYSIS_DIMENSION,
} from '../backend/src/ai/imageProcessing.js';

async function createImage(width, height, format = 'png') {
  return sharp({
    create: {
      width,
      height,
      channels: 4,
      background: { r: 180, g: 120, b: 80, alpha: 1 },
    },
  })[format]().toBuffer();
}

test('processes a valid PNG and preserves its format', async () => {
  const buffer = await createImage(400, 300);
  const result = await prepareImageForAnalysis({
    buffer,
    mimeType: 'image/png',
  });

  assert.equal(result.mimeType, 'image/png');
  assert.equal(result.width, 400);
  assert.equal(result.height, 300);
  assert.equal(result.wasResized, false);
  assert.ok(result.buffer.length > 0);
});

test('resizes oversized images without exceeding the analysis dimensions', async () => {
  const buffer = await createImage(3000, 2000);
  const result = await prepareImageForAnalysis({
    buffer,
    mimeType: 'image/png',
  });

  assert.ok(result.width <= MAX_ANALYSIS_DIMENSION);
  assert.ok(result.height <= MAX_ANALYSIS_DIMENSION);
  assert.equal(result.originalWidth, 3000);
  assert.equal(result.originalHeight, 2000);
  assert.equal(result.wasResized, true);
});

test('rejects unsupported MIME types', async () => {
  await assert.rejects(
    prepareImageForAnalysis({
      buffer: Buffer.from('not an image'),
      mimeType: 'image/gif',
    }),
    /Only JPEG, PNG and WebP/,
  );
});

test('rejects image data that does not match its declared MIME type', async () => {
  const buffer = await createImage(100, 100, 'png');

  await assert.rejects(
    prepareImageForAnalysis({
      buffer,
      mimeType: 'image/jpeg',
    }),
    /does not match its declared format/,
  );
});

test('rejects corrupted image data', async () => {
  await assert.rejects(
    prepareImageForAnalysis({
      buffer: Buffer.from('corrupted image data'),
      mimeType: 'image/png',
    }),
    /invalid, corrupted, or could not be safely processed/,
  );
});

test('rejects empty image buffers', async () => {
  await assert.rejects(
    prepareImageForAnalysis({
      buffer: Buffer.alloc(0),
      mimeType: 'image/png',
    }),
    /valid image is required/,
  );
});

test('processes JPEG images correctly', async () => {
  const buffer = await createImage(320, 240, 'jpeg');
  const result = await prepareImageForAnalysis({
    buffer,
    mimeType: 'image/jpeg',
  });

  assert.equal(result.mimeType, 'image/jpeg');
  assert.equal(result.width, 320);
  assert.equal(result.height, 240);
});

test('processes WebP images correctly', async () => {
  const buffer = await createImage(320, 240, 'webp');
  const result = await prepareImageForAnalysis({
    buffer,
    mimeType: 'image/webp',
  });

  assert.equal(result.mimeType, 'image/webp');
  assert.equal(result.width, 320);
  assert.equal(result.height, 240);
});

test('preserves transparency in PNG images', async () => {
  const buffer = await sharp({
    create: {
      width: 100,
      height: 100,
      channels: 4,
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    },
  }).png().toBuffer();

  const result = await prepareImageForAnalysis({
    buffer,
    mimeType: 'image/png',
  });

  const metadata = await sharp(result.buffer).metadata();
  assert.equal(metadata.hasAlpha, true);
});

test('corrects EXIF orientation for phone images', async () => {
  const buffer = await sharp({
    create: {
      width: 80,
      height: 40,
      channels: 3,
      background: { r: 120, g: 80, b: 160 },
    },
  }).jpeg().withMetadata({ orientation: 6 }).toBuffer();

  const result = await prepareImageForAnalysis({
    buffer,
    mimeType: 'image/jpeg',
  });

  assert.equal(result.originalWidth, 80);
  assert.equal(result.originalHeight, 40);
  assert.equal(result.width, 40);
  assert.equal(result.height, 80);
});


test('prepares current and earlier images without modifying original buffers', async () => {
  const { prepareVisionImages } = await import('../backend/src/ai/vision.js');
  const original = await createImage(3000, 2000, 'png');
  const earlier = await createImage(320, 240, 'jpeg');

  const result = await prepareVisionImages({
    imageBuffer: original,
    mimeType: 'image/png',
    contextImages: [
      { buffer: earlier, mimeType: 'image/jpeg', attachmentId: 'earlier-image' },
    ],
  });

  assert.equal(result.mimeType, 'image/png');
  assert.equal(result.contextImages[0].attachmentId, 'earlier-image');

  const currentMetadata = await sharp(result.imageBuffer).metadata();
  const earlierMetadata = await sharp(result.contextImages[0].buffer).metadata();

  assert.ok(currentMetadata.width <= MAX_ANALYSIS_DIMENSION);
  assert.ok(currentMetadata.height <= MAX_ANALYSIS_DIMENSION);
  assert.equal(earlierMetadata.format, 'jpeg');

  assert.equal((await sharp(original).metadata()).width, 3000);
  assert.equal((await sharp(earlier).metadata()).width, 320);
});
