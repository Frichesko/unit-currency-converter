const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = 3000;
const PUBLIC_DIR = path.resolve(__dirname, 'public');

// Локальний об'єкт курсів валют (запасне джерело замість зовнішнього API)
const localRates = {
    base: 'USD',
    date: '2026-12-19',
    rates: {
        USD: 1,
        EUR: 0.92,
        UAH: 41.5,
        GBP: 0.79,
        PLN: 4.05,
        CHF: 0.88,
        CAD: 1.40,
        JPY: 154.2
    }
};

const MIME_TYPES = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.svg': 'image/svg+xml'
};

// Заголовки безпеки: додано Content-Security-Policy; заголовок Access-Control-Allow-Origin: * прибрано,
// оскільки клієнт і API обслуговуються з одного origin (http://localhost:3000) і крос-доменний доступ не потрібен.
const SECURITY_HEADERS = {
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': [
        "default-src 'self'",
        "script-src 'self' https://unpkg.com 'unsafe-eval'",
        "style-src 'self' 'unsafe-inline'",
        "connect-src 'self'",
        "img-src 'self' data:",
        "object-src 'none'",
        "base-uri 'self'",
        "frame-ancestors 'none'"
    ].join('; ')
};

function sendJson(res, statusCode, payload) {
    res.writeHead(statusCode, {
        ...SECURITY_HEADERS,
        'Content-Type': 'application/json; charset=utf-8'
    });
    res.end(JSON.stringify(payload));
}

// Надійна перевірка статичного шляху: обмеження текою public/ через path.relative без startsWith
function resolveSafePublicPath(rawPathname) {
    let decoded;
    try {
        decoded = decodeURIComponent(rawPathname);
    } catch {
        return { error: 400 };
    }

    if (decoded.includes('\0')) {
        return { error: 400 };
    }

    const relRequest = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '');
    const segments = relRequest.split(/[\\/]+/).filter(Boolean);
    if (segments.some((seg) => seg === '..' || seg.startsWith('.'))) {
        return { error: 403 };
    }

    const candidate = path.resolve(PUBLIC_DIR, relRequest);
    const relativeToPublic = path.relative(PUBLIC_DIR, candidate);
    if (relativeToPublic.startsWith('..') || path.isAbsolute(relativeToPublic)) {
        return { error: 403 };
    }

    return { filePath: candidate };
}

// Створення HTTP-сервера для роздачі статичних файлів із public/ і API курсів валют
const server = http.createServer((req, res) => {
    const parsedUrl = new URL(req.url, `http://localhost:${PORT}`);
    const pathname = parsedUrl.pathname;

    if (pathname === '/api/rates' && req.method === 'GET') {
        const hasFrom = parsedUrl.searchParams.has('from');
        const hasTo = parsedUrl.searchParams.has('to');
        const hasAmount = parsedUrl.searchParams.has('amount');

        if (hasFrom || hasTo || hasAmount) {
            const fromRaw = parsedUrl.searchParams.get('from');
            const toRaw = parsedUrl.searchParams.get('to');
            const amountRaw = parsedUrl.searchParams.get('amount');

            const from = (fromRaw === null ? 'USD' : fromRaw).trim().toUpperCase();
            const to = (toRaw === null ? 'UAH' : toRaw).trim().toUpperCase();
            const amount = amountRaw === null ? 1 : Number(amountRaw);

            if (!from || !to || !localRates.rates[from] || !localRates.rates[to]) {
                return sendJson(res, 400, { error: `Непідтримуваний код валюти: ${toRaw || fromRaw || '(порожньо)'}` });
            }

            if (!Number.isFinite(amount) || amount <= 0) {
                return sendJson(res, 400, { error: 'Параметр amount має бути додатним числом' });
            }

            const result = Number(((localRates.rates[to] / localRates.rates[from]) * amount).toFixed(4));
            return sendJson(res, 200, {
                from,
                to,
                amount,
                result,
                date: localRates.date
            });
        }

        return sendJson(res, 200, localRates);
    }

    if (pathname.startsWith('/api/')) {
        return sendJson(res, 404, { error: 'Маршрут API не знайдено' });
    }

    const resolved = resolveSafePublicPath(pathname);
    if (resolved.error) {
        return sendJson(res, resolved.error, { error: resolved.error === 400 ? 'Некоректний шлях запиту' : 'Доступ заборонено' });
    }

    fs.realpath(resolved.filePath, (realErr, realFilePath) => {
        if (realErr) {
            res.writeHead(404, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
            res.end('Файл не знайдено');
            return;
        }

        const relReal = path.relative(PUBLIC_DIR, realFilePath);
        if (relReal.startsWith('..') || path.isAbsolute(relReal)) {
            return sendJson(res, 403, { error: 'Доступ заборонено' });
        }

        fs.stat(realFilePath, (statErr, stats) => {
            if (statErr || !stats.isFile()) {
                res.writeHead(404, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
                res.end('Файл не знайдено');
                return;
            }

            fs.readFile(realFilePath, (readErr, content) => {
                if (readErr) {
                    res.writeHead(500, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
                    res.end('Помилка читання файлу');
                    return;
                }
                const ext = path.extname(realFilePath).toLowerCase();
                res.writeHead(200, {
                    ...SECURITY_HEADERS,
                    'Content-Type': MIME_TYPES[ext] || 'application/octet-stream'
                });
                res.end(content);
            });
        });
    });
});

server.listen(PORT, () => {
    console.log(`Сервер запущено на http://localhost:${PORT}`);
});
