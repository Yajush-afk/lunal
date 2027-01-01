// Download (download) — Jiggicons, https://jiggicons.com
import type { JiggiconData } from 'jiggicons'
const download: JiggiconData = {
  v: 1,
  id: 'download',
  name: 'Download',
  category: 'Arrows & navigation',
  svg: {
    outline: {
      markup:
        '<g fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><g data-rig-layer="1" style="transform-box:view-box;transform-origin:50% 89.58%"><path d="M3.25 14.25L3.25 17.75A3 3 0 0 0 6.25 20.75L17.75 20.75A3 3 0 0 0 20.75 17.75L20.75 14.25"/></g><g data-rig-layer="0" style="transform-box:view-box;transform-origin:50% 37.5%"><path d="M12 3.25L12 15.25M7.5 10.75L11.58 14.83A0.6 0.6 0 0 0 12.42 14.83L16.5 10.75"/></g></g>',
      mass: [
        [12, 10.76, 37.44],
        [12, 18.99, 43.65],
      ],
    },
  },
  motion: {
    ms: 800,
    sound: [
      { m: 'air', t: 0.17, v: 0.3 },
      { m: 'plastic', t: 0.265, v: 1 },
    ],
    outline: [
      [
        -1,
        12,
        9,
        {
          y: {
            push: [
              [-1.6, 0, 0.16],
              [3.6, 0.14, 0.32],
            ],
            spring: [7.4, 0.54],
          },
        },
      ],
      [-1, 12, 21.5, { y: { push: [[0.9, 0.236, 0.345]], spring: [6.9, 0.33] } }],
    ],
    solid: [
      [
        -1,
        12,
        9,
        {
          y: {
            push: [
              [-1.8, 0, 0.16],
              [1, 0.14, 0.32],
            ],
            spring: [7.4, 0.54],
          },
        },
      ],
      [-1, 12, 21.5, { y: { push: [[0.9, 0.236, 0.345]], spring: [6.9, 0.33] } }],
    ],
    dir: [0, 1],
  },
}
export default download
