const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = 3000;

// Локальний об'єкт курсів валют (запасне джерело замість зовнішнього API)
const localRates = {
    base: 'USD',
    date: '2026-12-04',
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

function sendJson(res, statusCode, payload) {
    res.writeHead(statusCode, {
        'Content-Type': 'application/json; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
        'X-Content-Type-Options': 'nosniff'
    });
    res.end(JSON.stringify(payload));
}

// Створення HTTP-сервера для роздачі статичних файлів і API курсів валют
const server = http.createServer((req, res) => {
    const parsedUrl = new URL(req.url, `http://localhost:${PORT}`);
    const pathname = parsedUrl.pathname;

    if (pathname === '/api/rates' && req.method === 'GET') {
        const fromParam = parsedUrl.searchParams.get('from');
        const toParam = parsedUrl.searchParams.get('to');

        if (fromParam || toParam) {
            const from = (fromParam || 'USD').toUpperCase();
            const to = (toParam || 'UAH').toUpperCase();
            const amount = Number(parsedUrl.searchParams.get('amount') || 1);

            if (!localRates.rates[from] || !localRates.rates[to] || isNaN(amount) || amount <= 0) {
                return sendJson(res, 404, { error: `Непідтримуваний код валюти: ${toParam || fromParam}` });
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

    // Роздача статичних файлів застосунку з кореневої теки проєкту
    const safeRelPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    const filePath = path.resolve(path.join(__dirname, safeRelPath));
    if (!filePath.startsWith(path.resolve(__dirname))) {
        return sendJson(res, 403, { error: 'Доступ заборонено' });
    }

    fs.readFile(filePath, (err, content) => {
        if (err) {
            res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
            res.end('Файл не знайдено');
            return;
        }
        const ext = path.extname(filePath).toLowerCase();
        res.writeHead(200, {
            'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
            'X-Content-Type-Options': 'nosniff'
        });
        res.end(content);
    });
});

server.listen(PORT, () => {
    console.log(`Сервер запущено на http://localhost:${PORT}`);
});
