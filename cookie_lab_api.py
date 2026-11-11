"""W10 Task 2: a FastAPI test API that returns Set-Cookie, so DevTools can show storage and sending.

The lab cookie is HttpOnly: JavaScript cannot read it, yet the browser still sends it to the server.
Responses never echo complete cookie values; credentials are shown only as length + first characters.
"""
import secrets
from urllib.parse import unquote

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

from auth_api import NO_STORE

LAB_SECONDS = 600


def create_cookie_lab_router(auth) -> APIRouter:
    settings = auth.settings
    router = APIRouter(prefix='/api/cookie-lab', tags=['W10 cookie lab'])
    prefix = f'{settings.cookie_prefix}_'
    nickname_cookie = f'{prefix}nickname'

    def describe(name, value):
        if name == nickname_cookie:
            # Not a credential: show the nickname the page stored with document.cookie.
            return {'name': name, 'kind': 'JavaScript Cookie', 'value': unquote(value)[:40]}
        return {'name': name, 'kind': '登入憑證' if name == settings.session_cookie else '伺服器 Cookie',
                'length': len(value), 'preview': f'{value[:4]}…'}

    @router.post('/cookie')
    def set_lab_cookie():
        value = secrets.token_urlsafe(16)
        attributes = [f'Path={settings.cookie_path}', f'Max-Age={LAB_SECONDS}', 'HttpOnly']
        if settings.cookie_secure:
            attributes.append('Secure')
        attributes.append('SameSite=Lax')
        response = JSONResponse({
            'name': settings.lab_cookie, 'path': settings.cookie_path, 'domain': None, 'max_age': LAB_SECONDS,
            'http_only': True, 'secure': settings.cookie_secure, 'same_site': 'Lax',
            'set_cookie': f"{settings.lab_cookie}={value[:4]}…; {'; '.join(attributes)}",
        }, headers=NO_STORE)
        auth.set_cookie(response, settings.lab_cookie, value, LAB_SECONDS)
        return response

    @router.get('/echo')
    def echo(request: Request):
        ours = [describe(name, value) for name, value in request.cookies.items() if name.startswith(prefix)]
        session_values = auth.session_cookie_values(request)
        return JSONResponse({
            'cookies': ours,
            # Other apps on a shared host may send their own cookies here; only count them.
            'other_cookie_count': sum(1 for name in request.cookies if not name.startswith(prefix)),
            'session_cookie_received': bool(session_values),
            'duplicate_session_cookies': len(session_values) > 1,
            'lab_cookie_received': settings.lab_cookie in request.cookies,
        }, headers=NO_STORE)

    @router.delete('/cookie')
    def delete_lab_cookie():
        response = JSONResponse({'deleted': True, 'name': settings.lab_cookie}, headers=NO_STORE)
        auth.clear_cookie(response, settings.lab_cookie)
        return response

    return router
