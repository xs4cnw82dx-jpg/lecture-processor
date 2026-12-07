"""Shared response security headers."""

from __future__ import annotations

from urllib.parse import urlparse


def _sentry_connect_source(sentry_frontend_dsn: str = '') -> str:
    parsed = urlparse(str(sentry_frontend_dsn or '').strip())
    scheme = str(parsed.scheme or '').strip().lower()
    hostname = str(parsed.hostname or '').strip()
    if scheme not in {'http', 'https'} or not hostname:
        return ''
    port = parsed.port
    if port:
        return f'{scheme}://{hostname}:{port}'
    return f'{scheme}://{hostname}'


def _security_policy_sources(*, sentry_frontend_dsn, script_nonce, extra_frame_sources, firebase_auth_origin):
    script_sources = [
        "'self'",
        'https://www.gstatic.com',
        'https://apis.google.com',
        'https://browser.sentry-cdn.com',
    ]
    safe_nonce = str(script_nonce or '').strip()
    if safe_nonce:
        script_sources.insert(1, f"'nonce-{safe_nonce}'")
    frame_sources = [
        firebase_auth_origin,
        'https://accounts.google.com',
    ]
    for src in (extra_frame_sources or ()):
        safe_src = str(src or '').strip()
        if safe_src:
            frame_sources.append(safe_src)
    sources = {
        'default-src': ["'self'"],
        'base-uri': ["'self'"],
        'frame-ancestors': ["'none'"],
        'frame-src': frame_sources,
        'form-action': ["'self'"],
        'script-src': script_sources,
        'style-src': [
            "'self'",
            'https://fonts.googleapis.com',
            'https://api.fontshare.com',
        ],
        'font-src': [
            "'self'",
            'https://fonts.gstatic.com',
            'https://cdn.fontshare.com',
            'data:',
        ],
        'img-src': [
            "'self'",
            'data:',
            'blob:',
            'https://www.gstatic.com',
        ],
        'connect-src': [
            "'self'",
            'https://www.gstatic.com',
            'https://identitytoolkit.googleapis.com',
            'https://securetoken.googleapis.com',
            'https://browser.sentry-cdn.com',
        ],
        'media-src': [
            "'self'",
            'blob:',
            'data:',
        ],
        'object-src': ["'none'"],
    }
    sentry_connect_source = _sentry_connect_source(sentry_frontend_dsn)
    if sentry_connect_source:
        sources['connect-src'].append(sentry_connect_source)
    return sources


def build_content_security_policy(
    *, sentry_frontend_dsn: str = '', script_nonce: str = '', extra_frame_sources=None,
    firebase_auth_origin='https://lecture-processor-cdff6.firebaseapp.com', frame_ancestors="'none'",
):
    parts = []
    for directive, values in _security_policy_sources(
        sentry_frontend_dsn=sentry_frontend_dsn,
        script_nonce=script_nonce,
        extra_frame_sources=extra_frame_sources,
        firebase_auth_origin=firebase_auth_origin,
    ).items():
        unique_values = []
        if directive == 'frame-ancestors':
            values = [frame_ancestors]
        for value in values:
            if value not in unique_values:
                unique_values.append(value)
        parts.append(f"{directive} {' '.join(unique_values)}")
    return '; '.join(parts)


def apply_security_headers(response, *, request_is_secure=False, sentry_frontend_dsn: str = '', script_nonce: str = ''):
    response.headers.setdefault(
        'Content-Security-Policy',
        build_content_security_policy(
            sentry_frontend_dsn=sentry_frontend_dsn,
            script_nonce=script_nonce,
        ),
    )
    response.headers.setdefault('Referrer-Policy', 'strict-origin-when-cross-origin')
    response.headers.setdefault('X-Content-Type-Options', 'nosniff')
    response.headers.setdefault('X-Frame-Options', 'DENY')
    response.headers.setdefault('Permissions-Policy', 'camera=(), microphone=(self), geolocation=()')
    if request_is_secure:
        response.headers.setdefault('Strict-Transport-Security', 'max-age=31536000; includeSubDomains')
    return response
