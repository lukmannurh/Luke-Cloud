/* global self ReadableStream Response */

self.addEventListener('install', () => {
  self.skipWaiting()
})

self.addEventListener('activate', event => {
  event.waitUntil(self.clients.claim())
})

const map = new Map()

// This should be called once per download
// Each event has a dataChannel that the data will be piped through
self.onmessage = event => {
  // We send a heartbeat every x second to keep the
  // service worker alive if a transferable stream is not sent
  if (event.data === 'ping') {
    return
  }

  const data = event.data
  const downloadUrl = data.url || self.registration.scope + Math.random() + '/' + (typeof data === 'string' ? data : data.filename)
  const port = event.ports[0]
  const metadata = new Array(3) // [stream, data, port]

  metadata[1] = data
  metadata[2] = port

  // Note to self:
  // old streamsaver v1.2.0 might still use `readableStream`...
  // but v2.0.0 will always transfer the stream through MessageChannel #94
  if (event.data.readableStream) {
    metadata[0] = event.data.readableStream
  } else if (event.data.transferringReadable) {
    port.onmessage = evt => {
      port.onmessage = null
      metadata[0] = evt.data.readableStream
    }
  } else {
    metadata[0] = createStream(port)
  }

  map.set(downloadUrl, metadata)
  port.postMessage({ download: downloadUrl })
}

function createStream (port) {
  // ReadableStream is only supported by chrome 52
  return new ReadableStream({
    start (controller) {
      // When we receive data on the messageChannel, we write
      port.onmessage = ({ data }) => {
        if (data === 'end') {
          return controller.close()
        }

        if (data === 'abort') {
          controller.error('Aborted the download')
          return
        }

        controller.enqueue(data)
      }
    },
    cancel (reason) {
      console.log('user aborted', reason)
      port.postMessage({ abort: true })
    }
  })
}

self.addEventListener('fetch', event => {
  const url = event.request.url

  // this only works for Firefox
  if (url.endsWith('/ping')) {
    return event.respondWith(new Response('pong'))
  }

  const hijacke = map.get(url)

  if (!hijacke) return null

  const [ stream, data, port ] = hijacke

  map.delete(url)

  // Not comfortable letting any user control all headers
  // so we only copy over the length & disposition
  const responseHeaders = new Headers({
    'Content-Type': 'application/octet-stream; charset=utf-8',

    // To be on the safe side, The link can be opened in a iframe.
    // but octet-stream should stop it.
    'Content-Security-Policy': "default-src 'none'",
    'X-Content-Security-Policy': "default-src 'none'",
    'X-WebKit-CSP': "default-src 'none'",
    'X-XSS-Protection': '1; mode=block'
  })

  let headers = new Headers(data.headers || {})

  if (headers.has('Content-Length')) {
    responseHeaders.set('Content-Length', headers.get('Content-Length'))
  }

  if (headers.has('Content-Disposition')) {
    responseHeaders.set('Content-Disposition', headers.get('Content-Disposition'))
  }

  // data, data.filename and size should not be used anymore
  if (data.size) {
    console.warn('Depricated')
    responseHeaders.set('Content-Length', data.size)
  }

  let fileName = typeof data === 'string' ? data : data.filename
  if (fileName) {
    console.warn('Depricated')
    // Make filename RFC5987 compatible
    fileName = encodeURIComponent(fileName).replace(/['()]/g, escape).replace(/\*/g, '%2A')
    responseHeaders.set('Content-Disposition', "attachment; filename*=UTF-8''" + fileName)
  }

  event.respondWith(new Response(stream, { headers: responseHeaders }))

  port.postMessage({ debug: 'Download started' })
})

// ---- Luke Cloud PWA: cache app shell/static only ----
// Never cache API, auth, Supabase, or private files. StreamSaver
// downloads are handled by the fetch listener above; this listener
// must not respond to them.
// Version + precache list are injected at build time by vite.config.ts
// (hash of the built assets), so every deploy gets a fresh cache.
const PWA_CACHE = 'luke-cloud-shell-__LUKE_VERSION__'
const PWA_PRECACHE_RAW = '__LUKE_PRECACHE__'
const PWA_PRECACHE = PWA_PRECACHE_RAW.startsWith('[')
  ? JSON.parse(PWA_PRECACHE_RAW)
  : ['/offline.html', '/offline.js', '/manifest.webmanifest', '/theme-init.js',
     '/icons/icon-192.png', '/icons/icon-512.png', '/icons/icon-maskable-512.png']

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(PWA_CACHE)
      .then(c => Promise.allSettled(PWA_PRECACHE.map(u => c.add(u))))
      .catch(() => {})
  )
})

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys => Promise.all(
      keys.filter(k => k.startsWith('luke-cloud-shell-') && k !== PWA_CACHE)
          .map(k => caches.delete(k))))
  )
})

self.addEventListener('fetch', event => {
  const req = event.request
  if (req.method !== 'GET') return
  const url = new URL(req.url)
  if (url.origin !== self.location.origin) return
  if (map.has(req.url) || url.pathname.endsWith('/ping')) return
  if (url.pathname.startsWith('/api/')) return
  if (url.pathname === '/sw.js' || url.pathname === '/mitm.html' ||
      url.pathname === '/mitm.js') return

  if (req.mode === 'navigate') {
    // Network first so deploys and auth state are always fresh.
    // Cache a copy of the shell under a fixed key for offline use.
    event.respondWith(
      fetch(req).then(res => {
        if (res.ok && (res.headers.get('content-type') || '').includes('text/html')) {
          const copy = res.clone()
          caches.open(PWA_CACHE).then(c => c.put('/index.html', copy)).catch(() => {})
        }
        return res
      }).catch(async () =>
        (await caches.match('/index.html')) || caches.match('/offline.html'))
    )
    return
  }

  const isStatic = url.pathname.startsWith('/assets/') ||
    url.pathname.startsWith('/icons/') ||
    url.pathname === '/manifest.webmanifest' ||
    url.pathname === '/offline.html' ||
    url.pathname === '/offline.js' ||
    url.pathname === '/theme-init.js' ||
    url.pathname === '/favicon.ico' ||
    url.pathname === '/favicon.svg'
  if (!isStatic) return

  event.respondWith(
    caches.match(req).then(hit => hit || fetch(req).then(res => {
      if (res.ok) {
        const copy = res.clone()
        caches.open(PWA_CACHE).then(c => c.put(req, copy)).catch(() => {})
      }
      return res
    }))
  )
})
