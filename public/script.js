// Обрано Vue 3 через простий синтаксис шаблонів, вбудовану реактивність (v-model, computed, v-for) та підключення через CDN без збірки.

const API_URL = '/api/rates';
const STORAGE_KEY = 'converterHistory';
const MIGRATED_KEY = 'converterMigrated';
const DB_NAME = 'ConverterDB';
const DB_VERSION = 2;
const STORE_NAME = 'history';
const CACHE_STORE_NAME = 'ratesCache';
const FETCH_TIMEOUT_MS = 5000;
const RATES_CACHE_TTL_MS = 5 * 60 * 1000;

// Екранування спеціальних HTML-символів для запобігання XSS-ін'єкціям
function escapeHtml(str) {
    const map = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
    return String(str).replace(/[&<>"']/g, (ch) => map[ch]);
}

function saveToLocalStorage(items) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
}

function loadFromLocalStorage() {
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        const parsed = raw ? JSON.parse(raw) : [];
        return Array.isArray(parsed) ? parsed : [];
    } catch (error) {
        console.error('Пошкоджені дані в localStorage:', error);
        return [];
    }
}

// Відкриття або ініціалізація локальної бази даних IndexedDB
let dbPromise = null;

function openDB() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
        if (!window.indexedDB) {
            dbPromise = null;
            reject(new Error('IndexedDB не підтримується браузером'));
            return;
        }

        const request = indexedDB.open(DB_NAME, DB_VERSION);

        request.onupgradeneeded = (event) => {
            const db = event.target.result;
            if (!db.objectStoreNames.contains(STORE_NAME)) {
                db.createObjectStore(STORE_NAME, { keyPath: 'id', autoIncrement: true });
            }
            if (!db.objectStoreNames.contains(CACHE_STORE_NAME)) {
                db.createObjectStore(CACHE_STORE_NAME, { keyPath: 'key' });
            }
        };

        request.onsuccess = () => resolve(request.result);
        request.onerror = () => {
            dbPromise = null;
            reject(request.error);
        };
    });
    return dbPromise;
}

// Додавання або оновлення запису конвертації в IndexedDB
async function addItem(item) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).put(item);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
    });
}

// Отримання всіх записів історії з IndexedDB
async function getAllItems() {
    const db = await openDB();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const request = tx.objectStore(STORE_NAME).getAll();
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}

// Видалення запису історії за його ідентифікатором id
async function deleteItem(id) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).delete(id);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
    });
}


// Збереження останніх успішних курсів валют у кеш IndexedDB із часовою міткою
async function saveRatesCache(data) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(CACHE_STORE_NAME, 'readwrite');
        tx.objectStore(CACHE_STORE_NAME).put({
            key: 'latest',
            base: data.base,
            date: data.date,
            rates: data.rates,
            cachedAt: Date.now()
        });
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
    });
}

// Отримання кешованих курсів валют із IndexedDB для офлайн-режиму
async function loadRatesCache() {
    const db = await openDB();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(CACHE_STORE_NAME, 'readonly');
        const request = tx.objectStore(CACHE_STORE_NAME).get('latest');
        request.onsuccess = () => resolve(request.result || null);
        request.onerror = () => reject(request.error);
    });
}

// Запит fetch із обмеженням часу очікування через AbortController
async function fetchWithTimeout(url, timeoutMs = FETCH_TIMEOUT_MS) {
    const controller = new AbortController();
    const timerId = setTimeout(() => controller.abort(), timeoutMs);
    try {
        return await fetch(url, { signal: controller.signal });
    } finally {
        clearTimeout(timerId);
    }
}

const ConverterForm = {
    props: ['category', 'options', 'rates', 'lengthRates', 'massRates'],
    emits: ['add-history'],
    data() {
        return {
            amount: 1,
            fromUnit: this.options[0].value,
            toUnit: this.options[1] ? this.options[1].value : this.options[0].value
        };
    },
    watch: {
        options(newOpts) {
            this.fromUnit = newOpts[0].value;
            this.toUnit = newOpts[1] ? newOpts[1].value : newOpts[0].value;
        }
    },
    computed: {
        result() {
            const val = parseFloat(this.amount);
            if (!val || isNaN(val) || val <= 0) return 0;

            let res = 0;
            if (this.category === 'currency') {
                const rateFrom = this.rates[this.fromUnit] || 1;
                const rateTo = this.rates[this.toUnit] || 1;
                res = (val / rateFrom) * rateTo;
            } else if (this.category === 'length') {
                res = val * (this.lengthRates[this.fromUnit] / this.lengthRates[this.toUnit]);
            } else if (this.category === 'weight') {
                res = val * (this.massRates[this.fromUnit] / this.massRates[this.toUnit]);
            }
            return Number.isInteger(res) ? res : parseFloat(res.toFixed(4));
        }
    },
    methods: {
        saveConversion() {
            if (!this.amount || this.amount <= 0) return;
            this.$emit('add-history', {
                from: this.fromUnit,
                to: this.toUnit,
                amount: Number(this.amount),
                result: this.result,
                timestamp: Date.now()
            });
        }
    },
    template: `
        <section>
            <h2>Форма конвертації</h2>
            <form id="converter-form" @submit.prevent="saveConversion">
                <div class="converter-row">
                    <div class="field-col">
                        <div class="form-group">
                            <label for="set_type">Оберіть вхідну одиницю:</label>
                            <select id="set_type" v-model="fromUnit">
                                <option v-for="opt in options" :key="opt.value" :value="opt.value">{{ opt.label }}</option>
                            </select>
                        </div>

                        <div class="form-group">
                            <label for="set_convertation">Уведіть суму або значення (amount):</label>
                            <input
                                type="number"
                                id="set_convertation"
                                v-model.number="amount"
                                min="0.01"
                                step="any"
                                required
                                placeholder="Введіть число > 0"
                            >
                        </div>
                    </div>

                    <div class="action-col">
                        <button type="submit" id="cnvrt_btn">Зберегти в історію</button>
                    </div>

                    <div class="field-col">
                        <div class="form-group">
                            <label for="get_type">Оберіть вихідну одиницю:</label>
                            <select id="get_type" v-model="toUnit">
                                <option v-for="opt in options" :key="opt.value" :value="opt.value">{{ opt.label }}</option>
                            </select>
                        </div>

                        <div class="form-group">
                            <label for="get_convertation">Отримана сума або значення:</label>
                            <output id="get_convertation">{{ result }} {{ toUnit }}</output>
                        </div>
                    </div>
                </div>
            </form>
        </section>
    `
};

/* Ручний рендер списку через DOM API (querySelector/innerHTML) з практикуму 7 замінено декларативними директивами v-for у Vue 3
function renderRates(ratesObj) {
    ratesContainer.innerHTML = '';
    for (const [currency, rate] of Object.entries(ratesObj)) {
        const li = document.createElement('li');
        li.textContent = `${currency}: ${rate}`;
        ratesContainer.append(li);
    }
}
*/


function renderHome(app) {
    app.stopChartAnimation();
    app.currentView = 'home';
    app.selectedOperation = null;
}

async function renderHistory(app) {
    app.currentView = 'history';
    app.selectedOperation = null;
    await app.refreshHistory();
}

async function renderHistoryDetail(app, params) {
    app.stopChartAnimation();
    app.currentView = 'detail';
    const id = Number(params.id);
    try {
        const allItems = await getAllItems();
        app.selectedOperation = allItems.find(item => item.id === id) || null;
    } catch (error) {
        app.selectedOperation = app.conversionHistory.find(item => item.id === id) || null;
    }
}

function renderNotFound(app) {
    app.stopChartAnimation();
    app.currentView = 'notFound';
    app.selectedOperation = null;
}

// Таблиця маршрутів SPA для переходу між формою, історією та деталями операції
const routes = [
    { path: '/', view: renderHome },
    { path: '/history', view: renderHistory },
    { path: '/history/:id', view: renderHistoryDetail }
];

function matchRoute(path) {
    const pathParts = path.split('/').filter(Boolean);
    for (const route of routes) {
        const routeParts = route.path.split('/').filter(Boolean);
        if (routeParts.length !== pathParts.length) continue;

        const params = {};
        const isMatch = routeParts.every((part, i) => {
            if (part.startsWith(':')) {
                params[part.slice(1)] = pathParts[i];
                return true;
            }
            return part === pathParts[i];
        });

        if (isMatch) return { view: route.view, params };
    }
    return null;
}

Vue.createApp({
    components: {
        ConverterForm
    },
    data() {
        return {
            category: 'currency',
            rates: {
                USD: 1,
                EUR: 0.92,
                UAH: 41.5
            },
            apiRates: {},
            lengthRates: {
                MM: 0.001,
                SM: 0.01,
                MT: 1,
                KM: 1000
            },
            massRates: {
                GR: 0.001,
                KG: 1,
                TN: 1000
            },
            unitOptions: {
                currency: [
                    { value: 'USD', label: 'USD (Долар США)' },
                    { value: 'EUR', label: 'EUR (Євро)' },
                    { value: 'UAH', label: 'UAH (Гривня)' }
                ],
                length: [
                    { value: 'MM', label: 'Міліметри (мм)' },
                    { value: 'SM', label: 'Сантиметри (см)' },
                    { value: 'MT', label: 'Метри (м)' },
                    { value: 'KM', label: 'Кілометри (км)' }
                ],
                weight: [
                    { value: 'GR', label: 'Грами (г)' },
                    { value: 'KG', label: 'Кілограми (кг)' },
                    { value: 'TN', label: 'Тони (т)' }
                ]
            },
            conversionHistory: [],
            ratesLoading: false,
            ratesError: '',
            ratesDate: '',
            dbError: '',
            chartProgress: 0,
            isAnimating: false,
            animationFrameId: null,
            currentView: 'home',
            selectedOperation: null,
            checkCurrency: '',
            serverCheckResult: '',
            ratesStatus: 'missing',
            ratesCachedAt: null
        };
    },
    computed: {
        ratesStatusLabel() {
            if (this.ratesStatus === 'fresh') return 'Курси: актуальні';
            if (this.ratesStatus === 'stale') return 'Курси: застарілі';
            return 'Курси: відсутні';
        }
    },
    methods: {
        formatTime(timestamp) {
            return new Date(timestamp).toLocaleTimeString('uk-UA', {
                hour: '2-digit',
                minute: '2-digit',
                second: '2-digit'
            });
        },
        formatDateTime(timestamp) {
            return new Date(timestamp).toLocaleString('uk-UA');
        },
        navigate(path) {
            const targetHash = '#' + path;
            if (location.hash !== targetHash) {
                location.hash = targetHash;
            } else {
                this.handleRouteChange();
            }
        },
        handleRouteChange() {
            const rawHash = location.hash.slice(1) || '/';
            const path = rawHash.startsWith('/') ? rawHash : '/' + rawHash;
            const matched = matchRoute(path);
            if (matched) {
                matched.view(this, matched.params);
            } else {
                renderNotFound(this);
            }
        },
        async initStorage() {
            try {
                const existing = await getAllItems();
                const isMigrated = localStorage.getItem(MIGRATED_KEY) === 'true';

                if (existing.length === 0 && !isMigrated) {
                    const lsItems = loadFromLocalStorage();
                    for (const item of lsItems) {
                        const { id, ...cleanItem } = item;
                        await addItem(cleanItem);
                    }
                    localStorage.setItem(MIGRATED_KEY, 'true');
                }

                await this.refreshHistory();
            } catch (error) {
                console.error('Помилка відкриття IndexedDB:', error);
                this.dbError = 'Локальне сховище IndexedDB недоступне. Використовується резервне збереження в localStorage.';
                this.conversionHistory = loadFromLocalStorage()
                    .sort((a, b) => b.timestamp - a.timestamp)
                    .slice(0, 10);
                if (this.currentView === 'history') {
                    this.$nextTick(() => this.startChartAnimation());
                }
            }
        },
        async refreshHistory() {
            const allItems = await getAllItems();
            this.conversionHistory = allItems
                .sort((a, b) => b.timestamp - a.timestamp)
                .slice(0, 10);
            if (this.currentView === 'history') {
                this.$nextTick(() => this.startChartAnimation());
            }
        },
        // Запуск анімованого малювання міні-графіка результатів на Canvas
        startChartAnimation() {
            this.stopChartAnimation();
            this.chartProgress = 0;
            this.isAnimating = true;
            this.animationFrameId = requestAnimationFrame(this.drawChartFrame);
        },
        // Зупинка циклу анімації Canvas через cancelAnimationFrame
        stopChartAnimation() {
            if (this.animationFrameId !== null) {
                cancelAnimationFrame(this.animationFrameId);
                this.animationFrameId = null;
            }
            this.isAnimating = false;
        },
        toggleChartAnimation() {
            if (this.isAnimating) {
                this.stopChartAnimation();
            } else {
                if (this.chartProgress >= 1) {
                    this.chartProgress = 0;
                }
                this.isAnimating = true;
                this.animationFrameId = requestAnimationFrame(this.drawChartFrame);
            }
        },
        // Побудова кадру лінійного графіка останніх конвертацій через 2D-контекст Canvas
        drawChartFrame() {
            const canvas = this.$refs.historyChart;
            if (!canvas) return;
            const ctx = canvas.getContext('2d');
            const w = canvas.width;
            const h = canvas.height;

            ctx.clearRect(0, 0, w, h);

            const ordered = [...this.conversionHistory].reverse();
            if (ordered.length === 0) {
                ctx.fillStyle = '#64748b';
                ctx.font = '14px system-ui, sans-serif';
                ctx.textAlign = 'center';
                ctx.fillText('Історія конвертацій порожня', w / 2, h / 2);
                this.isAnimating = false;
                this.animationFrameId = null;
                return;
            }

            const pad = 28;
            const values = ordered.map(item => item.result);
            const minVal = Math.min(...values);
            const maxVal = Math.max(...values);
            const range = maxVal - minVal || 1;

            const coords = values.map((val, i) => {
                const x = ordered.length === 1
                    ? w / 2
                    : pad + (i / (ordered.length - 1)) * (w - pad * 2);
                const y = ordered.length === 1
                    ? h / 2
                    : h - pad - ((val - minVal) / range) * (h - pad * 2);
                return { x, y, val };
            });

            ctx.strokeStyle = '#cbd5e1';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(pad, h - pad);
            ctx.lineTo(w - pad, h - pad);
            ctx.stroke();

            if (coords.length > 1) {
                const maxIdx = (coords.length - 1) * this.chartProgress;
                const fullIdx = Math.floor(maxIdx);

                ctx.strokeStyle = '#2563eb';
                ctx.lineWidth = 2.5;
                ctx.beginPath();
                ctx.moveTo(coords[0].x, coords[0].y);
                for (let i = 1; i <= fullIdx; i++) {
                    ctx.lineTo(coords[i].x, coords[i].y);
                }
                if (fullIdx < coords.length - 1) {
                    const frac = maxIdx - fullIdx;
                    const nx = coords[fullIdx].x + (coords[fullIdx + 1].x - coords[fullIdx].x) * frac;
                    const ny = coords[fullIdx].y + (coords[fullIdx + 1].y - coords[fullIdx].y) * frac;
                    ctx.lineTo(nx, ny);
                }
                ctx.stroke();
            }

            const visibleLimit = coords.length === 1
                ? 0
                : Math.floor((coords.length - 1) * this.chartProgress);

            ctx.font = '11px system-ui, sans-serif';
            ctx.textAlign = 'center';
            for (let i = 0; i <= visibleLimit; i++) {
                const pt = coords[i];
                ctx.fillStyle = '#2563eb';
                ctx.beginPath();
                ctx.arc(pt.x, pt.y, 4, 0, Math.PI * 2);
                ctx.fill();

                ctx.fillStyle = '#0f172a';
                ctx.fillText(String(pt.val), pt.x, pt.y - 10);
            }

            if (this.isAnimating && this.chartProgress < 1) {
                this.chartProgress = Math.min(1, this.chartProgress + 0.03);
                this.animationFrameId = requestAnimationFrame(this.drawChartFrame);
            } else {
                this.isAnimating = false;
                this.animationFrameId = null;
            }
        },
        async addToHistory(record) {
            try {
                await addItem(record);
                await this.refreshHistory();
            } catch (error) {
                console.error('Помилка збереження в IndexedDB:', error);
                this.dbError = 'Не вдалося зберегти запис у IndexedDB. Дані збережено у localStorage.';
                this.conversionHistory.unshift(record);
                this.conversionHistory = this.conversionHistory.slice(0, 10);
                saveToLocalStorage(this.conversionHistory);
            }
        },
        async removeHistoryItem(id) {
            try {
                await deleteItem(id);
                await this.refreshHistory();
            } catch (error) {
                console.error('Помилка видалення з IndexedDB:', error);
                this.dbError = 'Не вдалося видалити запис із IndexedDB.';
            }
        },
        // Безпечне виведення помилки сервера в DOM із екрануванням спецсимволів через escapeHtml()
        renderServerError(message) {
            const box = this.$refs.ratesErrorBox;
            if (!box) return;
            if (!message) {
                box.textContent = '';
                box.style.display = 'none';
                return;
            }
            box.innerHTML = `<strong>Помилка сервера:</strong> ${escapeHtml(message)}`;
            box.style.display = 'block';
        },
        updateCacheFreshness() {
            if (!this.ratesCachedAt || Object.keys(this.apiRates).length === 0) {
                this.ratesStatus = 'missing';
                return;
            }
            const isFresh = (Date.now() - this.ratesCachedAt) <= RATES_CACHE_TTL_MS;
            this.ratesStatus = isFresh ? 'fresh' : 'stale';
        },
        async checkCurrencyOnServer() {
            const code = this.checkCurrency.trim();
            if (!code) return;
            this.serverCheckResult = '';
            this.renderServerError('');

            try {
                const response = await fetchWithTimeout(`${API_URL}?from=USD&to=${encodeURIComponent(code)}`);
                const data = await response.json().catch(() => ({}));

                if (!response.ok) {
                    throw new Error(data.error || `Сервер відповів кодом ${response.status}`);
                }

                this.serverCheckResult = `1 ${data.from} = ${data.result} ${data.to} (курс на ${data.date})`;
            } catch (error) {
                console.error('Помилка перевірки валюти:', error);
                const msg = error.name === 'AbortError'
                    ? 'Перевищено час очікування відповіді сервера.'
                    : (error.message || 'Не вдалося перевірити курс валюти.');
                this.renderServerError(msg);
            }
        },
        // Отримання актуальних курсів із локального API з таймаутом та кешем IndexedDB
        async loadRates() {
            this.ratesLoading = true;
            this.renderServerError('');

            try {
                const response = await fetchWithTimeout(API_URL, FETCH_TIMEOUT_MS);

                if (!response.ok) {
                    const errData = await response.json().catch(() => ({}));
                    if (response.status === 400 || response.status === 422 || response.status === 404) {
                        throw new Error(errData.error || 'Перевірте код валюти');
                    }
                    throw new Error(errData.error || `Сервер відповів кодом ${response.status}`);
                }

                const data = await response.json();
                if (data.rates) {
                    Object.assign(this.rates, data.rates);
                    this.apiRates = data.rates;
                    this.ratesCachedAt = Date.now();
                    this.ratesStatus = 'fresh';
                    await saveRatesCache(data).catch((e) => console.error('Помилка запису кешу курсів:', e));
                }
                if (data.date) {
                    this.ratesDate = `Дата курсів: ${data.date} (Базова валюта: ${data.base})`;
                }
            } catch (error) {
                console.error('Помилка завантаження даних:', error);
                const isTimeout = error.name === 'AbortError';
                const baseMsg = isTimeout
                    ? 'Перевищено час очікування відповіді сервера (5 с).'
                    : (error.message || 'Не вдалося завантажити дані.');

                const cached = await loadRatesCache().catch(() => null);
                if (cached && cached.rates) {
                    Object.assign(this.rates, cached.rates);
                    this.apiRates = cached.rates;
                    this.ratesCachedAt = cached.cachedAt;
                    const isFresh = (Date.now() - cached.cachedAt) <= RATES_CACHE_TTL_MS;
                    this.ratesStatus = isFresh ? 'fresh' : 'stale';
                    this.ratesDate = `З кешу IndexedDB від ${this.formatDateTime(cached.cachedAt)} (Базова валюта: ${cached.base})`;
                    this.renderServerError(`${baseMsg} Показано ${isFresh ? 'актуальні' : 'застарілі'} курси з кешу.`);
                } else {
                    this.apiRates = {};
                    this.ratesCachedAt = null;
                    this.ratesStatus = 'missing';
                    this.ratesDate = '';
                    this.renderServerError(`${baseMsg} Кешовані курси відсутні.`);
                }
            } finally {
                this.ratesLoading = false;
            }
        }
    },
    mounted() {
        this.initStorage();
        this.loadRates();

        this._onHashChange = () => this.handleRouteChange();
        window.addEventListener('hashchange', this._onHashChange);

        this._onLinkClick = (event) => {
            const link = event.target.closest('a[data-link]');
            if (!link) return;
            event.preventDefault();
            const href = link.getAttribute('href') || '#/';
            const path = href.startsWith('#') ? href.slice(1) : href;
            this.navigate(path);
        };
        document.addEventListener('click', this._onLinkClick);

        this._cacheTimer = setInterval(() => this.updateCacheFreshness(), 30000);
        this.handleRouteChange();
    },
    beforeUnmount() {
        this.stopChartAnimation();
        clearInterval(this._cacheTimer);
        window.removeEventListener('hashchange', this._onHashChange);
        document.removeEventListener('click', this._onLinkClick);
    }
}).mount('#app');
