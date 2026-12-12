// 用假的 Discord 語音和 YouTube 模組測試歌單邏輯，不需要連網或 Bot Token
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');
const { EventEmitter } = require('events');

const fakeVoice = {
    AudioPlayerStatus: { Idle: 'idle', Playing: 'playing' },
    VoiceConnectionStatus: { Ready: 'ready', Disconnected: 'disconnected', Destroyed: 'destroyed', Signalling: 'signalling', Connecting: 'connecting' },
    NoSubscriberBehavior: { Pause: 'pause' },
    StreamType: { OggOpus: 'ogg/opus' },
    joinVoiceChannel: () => { throw new Error('use injected voice'); },
    createAudioPlayer: () => { throw new Error('use injected voice'); },
    createAudioResource: () => { throw new Error('use injected voice'); },
    entersState: async () => {},
};
const realLoad = Module._load;
Module._load = function (request, ...rest) {
    if (request === '@discordjs/voice') return fakeVoice;
    if (request === '@distube/ytdl-core') return () => { throw new Error('use injected ytdl'); };
    if (request === 'ffmpeg-static') return '/usr/bin/ffmpeg';
    return realLoad.call(this, request, ...rest);
};
const { MusicPlayer } = require('../utils/MusicPlayer');
Module._load = realLoad;

function setup({ readyFails = false, infoFails = false } = {}) {
    const log = [];
    const players = [];
    const connections = [];
    const voice = {
        joinVoiceChannel: (opts) => {
            const c = new EventEmitter();
            c.state = { status: 'ready' };
            c.subscribe = () => {};
            c.destroy = () => { c.state.status = 'destroyed'; log.push('destroy'); c.emit('destroyed'); };
            c.opts = opts;
            connections.push(c);
            return c;
        },
        entersState: async (target, status) => {
            if (readyFails && status === 'ready') throw new Error('timeout');
        },
        createAudioPlayer: () => {
            const p = new EventEmitter();
            p.play = (res) => log.push(`play:${res.metadata.title}`);
            p.stop = () => { log.push('stop'); p.emit('idle'); return true; };
            p.pause = () => true;
            p.unpause = () => true;
            players.push(p);
            return p;
        },
        createAudioResource: (stream, opts) => {
            assert.equal(opts.inputType, 'ogg/opus');
            return { metadata: opts.metadata };
        },
    };
    const ytdlLib = (url) => {
        const s = new EventEmitter();
        s.pipe = () => {};
        log.push(`stream:${url}`);
        return s;
    };
    ytdlLib.validateURL = (u) => u.startsWith('https://www.youtube.com/watch?v=');
    ytdlLib.getBasicInfo = async (u) => {
        if (infoFails) throw new Error('private video');
        const id = u.split('v=')[1];
        return { videoDetails: { title: `song-${id}`, video_url: u, isLive: false } };
    };
    const spawnFn = (cmd, args) => {
        assert.ok(args.includes('libopus'));
        const proc = new EventEmitter();
        proc.stdin = new EventEmitter();
        proc.stdout = new EventEmitter();
        proc.kill = () => log.push('kill');
        return proc;
    };
    const sent = [];
    const interaction = (channelId = 'vc1') => ({
        guildId: 'g1',
        guild: { voiceAdapterCreator: () => {} },
        member: { voice: { channel: channelId ? { id: channelId } : null } },
        channel: { send: async (t) => sent.push(t) },
        user: { tag: 'amy#0001' },
    });
    const mp = new MusicPlayer({ ytdlLib, spawnFn, voice });
    return { mp, log, players, connections, sent, interaction };
}

const url = (id) => `https://www.youtube.com/watch?v=${id}`;

test('plays the first song, queues the rest, and moves on when a song ends', async () => {
    const { mp, log, players, sent, interaction } = setup();
    assert.match((await mp.play(interaction(), url('a'))).message, /開始播放/);
    assert.match((await mp.play(interaction(), url('b'))).message, /已加入歌單/);
    assert.deepEqual(mp.getQueueList('g1').map((s) => s.title), ['song-a', 'song-b']);
    assert.ok(log.includes('play:song-a'));
    assert.ok(!log.includes('play:song-b'));

    players[0].emit('idle'); // song a finished
    assert.ok(log.includes('play:song-b'));
    assert.deepEqual(mp.getQueueList('g1').map((s) => s.title), ['song-b']);
    assert.ok(sent.some((t) => t.includes('song-b')));
    mp.leave('g1');
});

test('skip goes to the next song and stops the old ffmpeg', async () => {
    const { mp, log, interaction } = setup();
    await mp.play(interaction(), url('a'));
    await mp.play(interaction(), url('b'));
    assert.equal(mp.skip('g1'), true);
    assert.ok(log.includes('kill'));
    assert.deepEqual(mp.getQueueList('g1').map((s) => s.title), ['song-b']);
    mp.leave('g1');
});

test('leave clears everything and later commands say nothing is playing', async () => {
    const { mp, log, interaction } = setup();
    await mp.play(interaction(), url('a'));
    assert.equal(mp.leave('g1'), true);
    assert.ok(log.includes('destroy'));
    assert.deepEqual(mp.getQueueList('g1'), []);
    assert.equal(mp.skip('g1'), false);
    assert.equal(mp.pause('g1'), false);
    assert.equal(mp.leave('g1'), false);
});

test('a dropped connection that cannot reconnect cleans up', async () => {
    const { mp, connections, interaction } = setup();
    await mp.play(interaction(), url('a'));
    connections[0].destroy();
    assert.equal(mp.getQueue('g1'), null);
});

test('rejects bad input with a clear message', async () => {
    const { mp, interaction } = setup();
    assert.match((await mp.play(interaction(null), url('a'))).message, /請先加入語音頻道/);
    assert.match((await mp.play(interaction(), 'not a url')).message, /YouTube 影片網址/);
    await mp.play(interaction('vc1'), url('a'));
    assert.match((await mp.play(interaction('vc2'), url('b'))).message, /別的語音頻道/);
    mp.leave('g1');

    const failing = setup({ infoFails: true });
    assert.match((await failing.mp.play(failing.interaction(), url('x'))).message, /找不到這首歌/);
    const noJoin = setup({ readyFails: true });
    assert.match((await noJoin.mp.play(noJoin.interaction(), url('x'))).message, /連不上語音頻道/);
    assert.equal(noJoin.mp.getQueue('g1'), null);
});
