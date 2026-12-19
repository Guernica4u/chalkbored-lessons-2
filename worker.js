// Runs only for .unityweb, .br and .gz files and Module-011's saved server replies (run_worker_first in wrangler.jsonc); everything else is
// served straight from the static files. Packed Unity files (listed in packed.json by
// list-files.mjs) go out byte for byte with Content-Encoding, so the browser unpacks them natively
// instead of Unity's slow JavaScript fallback.
import packed from './packed.json';

export default {
  async fetch(request, env) {
    // Module-011 saves player settings with PATCH; the saved copies of its server replies are static
    // files, so answer with the stored reply plus the sent changes (nothing is kept between visits).
    const url = new URL(request.url);
    // Its stored player reply has one fixed id, so each browser gets its own id in a cookie,
    // or two students on the same game server would share one player.
    if (url.pathname.startsWith('/LESSONS/Module-011/ships3d-game/me/')) {
      const stored = await env.ASSETS.fetch(new Request(new URL(url.pathname, url), { method: 'GET' }));
      let body = {};
      try { body = stored.ok ? await stored.json() : {}; } catch (e) {}
      if (!['GET', 'HEAD'].includes(request.method)) {
        try { Object.assign(body, await request.json()); } catch (e) {}
      }
      let id = ((request.headers.get('Cookie') || '').match(/(?:^|; )s3d=([0-9A-F-]{36})/) || [])[1];
      const fresh = !id;
      if (fresh) id = crypto.randomUUID().toUpperCase();
      body.id = id;
      body.signinId = id.slice(9, 28);
      const res = Response.json(body);
      if (fresh) res.headers.set('Set-Cookie', `s3d=${id}; Path=/LESSONS/Module-011/; Max-Age=31536000; Secure; SameSite=Lax`);
      return res;
    }
    if (url.pathname.startsWith('/LESSONS/Module-011/ships3d-game/') && !['GET', 'HEAD'].includes(request.method)) {
      return Response.json({});
    }
    const res = await env.ASSETS.fetch(request);
    const enc = packed[decodeURIComponent(new URL(request.url).pathname)];
    if (!enc || res.status !== 200) return res;
    const headers = new Headers(res.headers);
    headers.set('Content-Encoding', enc);
    headers.delete('Content-Length');
    // 'manual': the body is already compressed, so the runtime must not compress it again
    return new Response(res.body, { status: 200, headers, encodeBody: 'manual' });
  },
};
