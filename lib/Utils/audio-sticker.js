import { Boom } from '@hapi/boom';
import { spawn } from 'child_process';
import { randomUUID } from 'crypto';
import { readFile, writeFile, unlink } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

export const isOggOpus = (buffer) => Buffer.isBuffer(buffer) &&
    buffer.length > 4 &&
    buffer.toString('ascii', 0, 4) === 'OggS' &&
    buffer.includes(Buffer.from('OpusHead'));

// Pakai file sementara: MP4/M4A dengan "moov" di akhir file gagal dibaca lewat pipe
export const convertToOggOpus = async (buffer) => {
    if (isOggOpus(buffer)) {
        return buffer;
    }
    const input = join(tmpdir(), `as-${randomUUID()}`);
    const output = `${input}.ogg`;
    try {
        await writeFile(input, buffer);
        await new Promise((resolve, reject) => {
            const proc = spawn(process.env.FFMPEG_PATH || 'ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', input, '-vn', '-ac', '1', '-ar', '48000', '-c:a', 'libopus', '-b:a', '64k', '-f', 'ogg', output], { stdio: ['ignore', 'ignore', 'pipe'] });
            const errChunks = [];
            proc.stderr.on('data', chunk => errChunks.push(chunk));
            proc.on('error', err => reject(new Boom(`ffmpeg failed to start: ${err.message}`, { statusCode: 500 })));
            proc.on('close', code => code === 0
                ? resolve()
                : reject(new Boom(`ffmpeg exited with code ${code}: ${Buffer.concat(errChunks).toString('utf8').slice(0, 500)}`, { statusCode: 500 })));
        });
        return await readFile(output);
    }
    finally {
        await Promise.all([input, output].map(file => unlink(file).catch(() => { })));
    }
};
