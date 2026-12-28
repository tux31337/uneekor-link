import { readFileSync } from 'node:fs';

// A 2x2 JPEG with a frame-specific comment. The MP4 is three silent blue frames
// (32x32 MPEG-4, 5 fps). A free box distinguishes left from right in transit.
const jpeg = Buffer.from(
    '/9j/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAACAAIDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAP/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAABv/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AJAF4k//2Q==',
    'base64',
);
const clip = readFileSync(new URL('./fixtures/shot.mp4', import.meta.url));
export const image = (index) => Buffer.concat([jpeg.subarray(0, 2), Buffer.from([255, 254, 0, 3, index]), jpeg.subarray(2)]);
export const video = (index) => Buffer.concat([clip, Buffer.from([0, 0, 0, 9]), Buffer.from('free'), Buffer.from([index])]);
