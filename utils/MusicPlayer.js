const { spawn } = require('child_process');
const {
    joinVoiceChannel,
    createAudioPlayer,
    createAudioResource,
    AudioPlayerStatus,
    VoiceConnectionStatus,
    entersState,
    NoSubscriberBehavior,
    StreamType,
} = require('@discordjs/voice');
const ytdl = require('@distube/ytdl-core');

let ffmpegPath = 'ffmpeg';
try {
    ffmpegPath = require('ffmpeg-static') || 'ffmpeg';
} catch {
    // fall back to ffmpeg on PATH
}

// 歌單播完後，閒置多久自動離開語音頻道
const IDLE_LEAVE_MS = 5 * 60 * 1000;

class MusicPlayer {
    constructor({ ytdlLib = ytdl, spawnFn = spawn, voice = null } = {}) {
        this.ytdl = ytdlLib;
        this.spawn = spawnFn;
        this.voice = voice || {
            joinVoiceChannel,
            createAudioPlayer,
            createAudioResource,
            entersState,
        };
        // guildId -> { connection, player, songs, textChannel, voiceChannelId, process, idleTimer }
        this.queues = new Map();
    }

    getQueue(guildId) {
        return this.queues.get(guildId) || null;
    }

    async join(interaction) {
        const voiceChannel = interaction.member?.voice?.channel;
        if (!voiceChannel) return null;
        const guildId = interaction.guildId;

        const connection = this.voice.joinVoiceChannel({
            channelId: voiceChannel.id,
            guildId,
            adapterCreator: interaction.guild.voiceAdapterCreator,
            selfDeaf: true,
        });

        try {
            await this.voice.entersState(connection, VoiceConnectionStatus.Ready, 20_000);
        } catch (error) {
            connection.destroy();
            throw new Error('連不上語音頻道，請確認機器人有「連線」和「說話」權限。');
        }

        const player = this.voice.createAudioPlayer({
            behaviors: { noSubscriber: NoSubscriberBehavior.Pause },
        });
        connection.subscribe(player);

        const queue = {
            connection,
            player,
            songs: [],
            textChannel: interaction.channel,
            voiceChannelId: voiceChannel.id,
            process: null,
            idleTimer: null,
        };
        this.queues.set(guildId, queue);

        // 播完、被跳過或播放出錯後，播放器都會回到 Idle，在這裡接下一首
        player.on(AudioPlayerStatus.Idle, () => this.next(guildId));
        player.on('error', (error) => {
            console.error('Audio Player Error:', error.message);
            this.notify(queue, `這首播不了，跳下一首：${queue.songs[0]?.title || ''}`);
        });

        // 被踢出或網路斷線時，先試著重連，失敗就清掉
        connection.on(VoiceConnectionStatus.Disconnected, async () => {
            try {
                await Promise.race([
                    this.voice.entersState(connection, VoiceConnectionStatus.Signalling, 5_000),
                    this.voice.entersState(connection, VoiceConnectionStatus.Connecting, 5_000),
                ]);
            } catch {
                this.cleanup(guildId);
            }
        });
        connection.on(VoiceConnectionStatus.Destroyed, () => this.cleanup(guildId, { destroy: false }));

        return queue;
    }

    notify(queue, text) {
        Promise.resolve(queue.textChannel?.send?.(text)).catch(() => {});
    }

    stopProcess(queue) {
        if (queue.process) {
            queue.process.kill('SIGKILL');
            queue.process = null;
        }
    }

    // 先把 YouTube 音訊用 ffmpeg 轉成 Ogg Opus，Discord 就不需要另外裝 Opus 編碼器
    createStream(queue, song) {
        const source = this.ytdl(song.url, {
            filter: 'audioonly',
            quality: 'highestaudio',
            highWaterMark: 1 << 25,
        });
        const ffmpeg = this.spawn(
            ffmpegPath,
            [
                '-loglevel', 'error',
                '-i', 'pipe:0',
                '-vn',
                '-c:a', 'libopus',
                '-ar', '48000',
                '-ac', '2',
                '-b:a', '128k',
                '-f', 'ogg',
                'pipe:1',
            ],
            { stdio: ['pipe', 'pipe', 'ignore'] },
        );
        source.on('error', (error) => {
            console.error('YouTube stream error:', error.message);
            ffmpeg.kill('SIGKILL');
        });
        ffmpeg.on('error', (error) => console.error('ffmpeg error:', error.message));
        ffmpeg.stdin.on('error', () => {}); // ffmpeg 結束時 pipe 會斷，忽略
        source.pipe(ffmpeg.stdin);
        queue.process = ffmpeg;
        return ffmpeg.stdout;
    }

    playCurrent(guildId) {
        const queue = this.getQueue(guildId);
        if (!queue || queue.songs.length === 0) return;
        clearTimeout(queue.idleTimer);
        queue.idleTimer = null;
        this.stopProcess(queue);
        const song = queue.songs[0];
        try {
            const stream = this.createStream(queue, song);
            const resource = this.voice.createAudioResource(stream, {
                inputType: StreamType.OggOpus,
                metadata: song,
            });
            queue.player.play(resource);
        } catch (error) {
            console.error('Play Song Error:', error);
            this.notify(queue, `這首播不了：${song.title}`);
            this.next(guildId);
        }
    }

    next(guildId) {
        const queue = this.getQueue(guildId);
        if (!queue) return;
        this.stopProcess(queue);
        queue.songs.shift();
        if (queue.songs.length > 0) {
            this.notify(queue, `正在播放：**${queue.songs[0].title}**`);
            this.playCurrent(guildId);
        } else if (!queue.idleTimer) {
            queue.idleTimer = setTimeout(() => {
                this.notify(queue, '歌單播完一段時間了，豬腦先下線。');
                this.leave(guildId);
            }, IDLE_LEAVE_MS);
            queue.idleTimer.unref?.();
        }
    }

    async play(interaction, url) {
        const guildId = interaction.guildId;
        const memberChannel = interaction.member?.voice?.channel;
        if (!memberChannel) return { success: false, message: '請先加入語音頻道！' };

        if (!this.ytdl.validateURL(url)) {
            return { success: false, message: '請貼上 YouTube 影片網址（例如 https://www.youtube.com/watch?v=...）。' };
        }

        let queue = this.getQueue(guildId);
        if (queue && queue.voiceChannelId !== memberChannel.id) {
            return { success: false, message: '豬腦正在別的語音頻道放歌，請先過去或用 /leave。' };
        }

        let info;
        try {
            info = await this.ytdl.getBasicInfo(url);
        } catch (error) {
            console.error('getBasicInfo error:', error.message);
            return { success: false, message: '找不到這首歌，可能是私人影片、有年齡限制，或網址錯了。' };
        }
        if (info.videoDetails.isLive) {
            return { success: false, message: '目前不支援直播。' };
        }

        if (!queue) {
            try {
                queue = await this.join(interaction);
            } catch (error) {
                return { success: false, message: error.message };
            }
        }
        queue.textChannel = interaction.channel;

        const song = {
            title: info.videoDetails.title,
            url: info.videoDetails.video_url,
            requester: interaction.user.tag,
        };
        queue.songs.push(song);

        if (queue.songs.length === 1) {
            this.playCurrent(guildId);
            return { success: true, message: `開始播放：**${song.title}**` };
        }
        return { success: true, message: `已加入歌單，前面還有 ${queue.songs.length - 1} 首：**${song.title}**` };
    }

    pause(guildId) {
        const queue = this.getQueue(guildId);
        return !!queue && queue.player.pause();
    }

    resume(guildId) {
        const queue = this.getQueue(guildId);
        return !!queue && queue.player.unpause();
    }

    skip(guildId) {
        const queue = this.getQueue(guildId);
        if (!queue || queue.songs.length === 0) return false;
        // stop() 會讓播放器回到 Idle，自動播下一首
        queue.player.stop(true);
        return true;
    }

    getQueueList(guildId) {
        return this.getQueue(guildId)?.songs || [];
    }

    cleanup(guildId, { destroy = true } = {}) {
        const queue = this.getQueue(guildId);
        if (!queue) return false;
        this.queues.delete(guildId);
        clearTimeout(queue.idleTimer);
        queue.songs = [];
        this.stopProcess(queue);
        queue.player.stop(true);
        if (destroy && queue.connection.state.status !== VoiceConnectionStatus.Destroyed) {
            queue.connection.destroy();
        }
        return true;
    }

    leave(guildId) {
        return this.cleanup(guildId);
    }
}

module.exports = new MusicPlayer();
module.exports.MusicPlayer = MusicPlayer;
