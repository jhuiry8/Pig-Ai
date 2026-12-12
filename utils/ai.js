const { GoogleGenAI } = require('@google/genai');

const SYSTEM_PROMPT = `你是一個名為「豬腦」的 Discord 機器人。
你的說話風格有點屁孩、喜歡吐槽，但還是會回答問題。
你會用繁體中文回應。
如果遇到不懂的問題，你可以隨便敷衍過去。
請不要在回覆中加入 markdown 的標題，直接口語化回答。`;

const MODEL = process.env.GEMINI_MODEL || 'gemini-2.5-flash';
// Discord 一則訊息最多 2000 字
const DISCORD_LIMIT = 2000;

let ai = null;
if (process.env.GEMINI_API_KEY) {
    try {
        ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
    } catch (error) {
        console.error('Gemini init error', error);
    }
}

function isReady() {
    return ai !== null;
}

async function ask(userMessage) {
    const response = await ai.models.generateContent({
        model: MODEL,
        contents: userMessage,
        config: { systemInstruction: SYSTEM_PROMPT },
    });
    const text = (response.text || '').trim();
    return text || '豬腦想不出來，換個問法吧。';
}

// 把長回覆切成多段，每段不超過 Discord 的字數上限
function splitForDiscord(text, limit = DISCORD_LIMIT) {
    const chunks = [];
    let rest = text;
    while (rest.length > limit) {
        let cut = rest.lastIndexOf('\n', limit);
        if (cut < limit / 2) cut = limit;
        chunks.push(rest.slice(0, cut));
        rest = rest.slice(cut).replace(/^\n/, '');
    }
    if (rest) chunks.push(rest);
    return chunks;
}

module.exports = { isReady, ask, splitForDiscord, NOT_READY: '目前尚未設定 Gemini API Key，所以豬腦還沒變聰明。請主人先去設定 `.env`。' };
