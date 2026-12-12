"""Private Supabase asset storage through server-only credentials."""
from __future__ import annotations

import io
import os
import threading
import urllib.error
import urllib.parse
import urllib.request
import warnings

from PIL import Image, UnidentifiedImageError

from lecture_processor.domains.books.model import BookError

from lecture_processor.runtime.environment import strict_int_env


MAX_BYTES = min(10, strict_int_env('BOOK_IMAGE_MAX_MB', 10)) * 1024 * 1024
BOOK_BYTES = strict_int_env('BOOK_ASSETS_MAX_MB', 25) * 1024 * 1024
GLOBAL_BYTES = strict_int_env('BOOK_STORAGE_MAX_MB', 750) * 1024 * 1024
MONTHLY_BYTES = strict_int_env('BOOK_TRANSFER_MAX_MB', 4096) * 1024 * 1024


def configured():
    return bool(os.getenv('BOOK_STORAGE_URL') and os.getenv('BOOK_STORAGE_KEY'))


def request(method, path, data=None, content_type='application/octet-stream', *, max_response_bytes=None, timeout=30):
    if not configured():
        raise BookError('Image cloud saving is not available yet. Your image stays safely in this browser.', 503)
    base = os.environ['BOOK_STORAGE_URL'].rstrip('/')
    if not base.startswith('https://'):
        raise BookError('Image storage is unavailable. Please try again later.', 503)
    bucket = os.getenv('BOOK_STORAGE_BUCKET', 'book-images')
    url = base + '/storage/v1/object/' + urllib.parse.quote(bucket, safe='') + '/' + urllib.parse.quote(path, safe='/')
    req = urllib.request.Request(url, data=data, method=method, headers={
        'Authorization': 'Bearer ' + os.environ['BOOK_STORAGE_KEY'],
        'apikey': os.environ['BOOK_STORAGE_KEY'],
        'Content-Type': content_type,
        'x-upsert': 'false',
    })
    try:
        with urllib.request.urlopen(req, timeout=timeout) as response:
            return response.read((MAX_BYTES if max_response_bytes is None else max_response_bytes) + 1)
    except urllib.error.HTTPError as error:
        if method == 'DELETE' and error.code == 404:
            return b''
        raise BookError('Image storage could not finish this request. Please retry; your original is safe.', 503) from error
    except (urllib.error.URLError, TimeoutError) as error:
        raise BookError('Image storage could not be reached. Please retry; your original is safe.', 503) from error


# Rotations and mirrors that a camera records in EXIF, applied as ImageOps.exif_transpose does.
_ORIENTATION = 0x0112
_TRANSPOSE = {2: Image.Transpose.FLIP_LEFT_RIGHT, 3: Image.Transpose.ROTATE_180, 4: Image.Transpose.FLIP_TOP_BOTTOM,
              5: Image.Transpose.TRANSPOSE, 6: Image.Transpose.ROTATE_270, 7: Image.Transpose.TRANSVERSE,
              8: Image.Transpose.ROTATE_90}
_QUARTER_TURNS = {Image.Transpose.TRANSPOSE, Image.Transpose.ROTATE_270, Image.Transpose.TRANSVERSE,
                  Image.Transpose.ROTATE_90}
PREVIEW_SIZE = (1600, 1600)
# A large photo needs a lot of memory for a moment while it is decoded, so one image is decoded at a time.
_decoding = threading.BoundedSemaphore(1)


def _preview(image):
    """Shrink a just-opened image to the preview without keeping extra full-size copies."""
    # A JPEG is decoded directly at a smaller scale; other images shrink right after decoding.
    image.draft(None, PREVIEW_SIZE)
    if image.mode in ('1', 'P'):
        # Palette images only resize well in full colour.
        image = image.convert('RGBA' if 'transparency' in image.info else 'RGB')
    image.thumbnail(PREVIEW_SIZE)
    return image


def validate_image(data):
    """Check an uploaded image and return its upright size, a WebP preview and its MIME type."""
    if len(data) > MAX_BYTES:
        raise BookError('This image is larger than 10 MB. Choose a smaller file.')
    try:
        with _decoding, warnings.catch_warnings():
            warnings.simplefilter('error', Image.DecompressionBombWarning)
            image = Image.open(io.BytesIO(data))
            if image.format not in ('PNG', 'JPEG', 'WEBP'):
                raise BookError('Choose a PNG, JPEG or WebP image.')
            if image.width * image.height > 32_000_000 or min(image.size) < 1:
                raise BookError('This image is too large. Resize it to at most 32 megapixels.')
            mime, (width, height) = Image.MIME[image.format], image.size
            # Keep the supplied bytes as the original; the preview has no camera metadata.
            preview = _preview(image)
            turn = _TRANSPOSE.get(image.getexif().get(_ORIENTATION))
            if turn is not None:
                preview = preview.transpose(turn)
                if turn in _QUARTER_TURNS:
                    width, height = height, width
            mode = 'RGBA' if 'A' in preview.getbands() or 'transparency' in preview.info else 'RGB'
            if preview.mode != mode:
                preview = preview.convert(mode)
            output = io.BytesIO()
            preview.save(output, 'WEBP', quality=88)
            return (width, height), output.getvalue(), mime
    except (UnidentifiedImageError, OSError, Image.DecompressionBombError, Image.DecompressionBombWarning) as error:
        raise BookError('This file is not a supported image. Choose a PNG, JPEG or WebP.') from error
