const express = require('express');
const path = require('path');
const bing = require('bing-translate-api');
const app = express();
const PORT = process.env.PORT || 3000;

// Bing Translate max text length per call
const BING_MAX_LEN = 5000;

app.use(express.json({ limit: '10mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// ---- Language code mapping ----
const LANG_MAP = {
    'zh-CN': 'zh-Hans',
    'zh': 'zh-Hans',
    'zh-Hans': 'zh-Hans',
    'en': 'en',
    'auto': null,
};
const REV_LANG_MAP = { 'zh-Hans': 'zh-CN', 'en': 'en' };

// ---- Helpers ----
function chunkText(text, maxLen) {
    if (text.length <= maxLen) return [text];
    const chunks = [];
    let start = 0;
    while (start < text.length) {
        if (start + maxLen >= text.length) {
            chunks.push(text.slice(start));
            break;
        }
        let end = start + maxLen;
        const snippet = text.slice(start, end);
        const breakAt = Math.max(
            snippet.lastIndexOf('\n'),
            snippet.lastIndexOf('。'), snippet.lastIndexOf('！'), snippet.lastIndexOf('？'),
            snippet.lastIndexOf('. '), snippet.lastIndexOf('! '), snippet.lastIndexOf('? '),
            snippet.lastIndexOf('；'), snippet.lastIndexOf('，'),
        );
        if (breakAt > maxLen * 0.4) {
            end = start + breakAt + 1;
        }
        chunks.push(text.slice(start, end));
        start = end;
    }
    return chunks;
}

async function translateText(text, source, target) {
    const bingSrc = LANG_MAP[source] !== undefined ? LANG_MAP[source] : null;
    const bingTgt = LANG_MAP[target] || 'en';

    if (text.length > BING_MAX_LEN) {
        const chunks = chunkText(text, BING_MAX_LEN);
        // Parallel translation with limited concurrency
        const results = await parallelTranslate(chunks, bingSrc, bingTgt);
        let fullText = '';
        let detected = null;
        for (const r of results) {
            fullText += r.text;
            if (!detected && r.detected) detected = r.detected;
        }
        return { text: fullText, detected };
    }

    return callBing(text, bingSrc, bingTgt, source);
}

async function callBing(text, src, tgt, origSource) {
    const result = await bing.translate(text, src, tgt, { correct: false });
    let detected = null;
    if (origSource === 'auto' && result.language && result.language.from) {
        detected = REV_LANG_MAP[result.language.from] || result.language.from;
    }
    return { text: result.translation, detected };
}

// Parallel translation with concurrency limit
async function parallelTranslate(chunks, src, tgt, concurrency = 5) {
    const results = new Array(chunks.length);
    let nextIdx = 0;

    async function worker() {
        while (nextIdx < chunks.length) {
            const idx = nextIdx++;
            const result = await bing.translate(chunks[idx], src, tgt, { correct: false });
            let detected = null;
            if (!src && result.language && result.language.from) {
                detected = REV_LANG_MAP[result.language.from] || result.language.from;
            }
            results[idx] = { text: result.translation, detected };
        }
    }

    const workers = Math.min(concurrency, chunks.length);
    await Promise.all(Array.from({ length: workers }, () => worker()));
    return results;
}

// ---- Single-chunk translation (auto-chunks long text internally) ----
app.post('/api/translate', async (req, res) => {
    const { text, source, target } = req.body;
    if (!text || !text.trim()) {
        return res.json({ text: '', detected: null });
    }
    try {
        const result = await translateText(text, source, target);
        res.json(result);
    } catch (err) {
        console.error('Translation error:', err.message);
        res.status(502).json({ error: err.message || '翻译服务暂时不可用' });
    }
});

// ---- Multi-chunk batch translation (parallel) ----
app.post('/api/translate/batch', async (req, res) => {
    const { chunks, source, target } = req.body;
    if (!chunks || !Array.isArray(chunks) || chunks.length === 0) {
        return res.json({ results: [], detected: null });
    }
    try {
        const bingSrc = LANG_MAP[source] !== undefined ? LANG_MAP[source] : null;
        const bingTgt = LANG_MAP[target] || 'en';
        const results = await parallelTranslate(chunks, bingSrc, bingTgt);
        res.json({
            results: results.map(r => r.text),
            detected: results.find(r => r.detected)?.detected || null,
        });
    } catch (err) {
        console.error('Batch translation error:', err.message);
        res.status(502).json({ error: err.message || '翻译服务暂时不可用' });
    }
});

// ---- Serve frontend ----
app.get('*', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.listen(PORT, () => {
    console.log(`🌐 中英互译服务已启动: http://localhost:${PORT}`);
    console.log(`   引擎: Microsoft Bing Translator · 支持任意长度文本`);
});
