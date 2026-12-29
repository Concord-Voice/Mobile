/**
 * Vector icons using exact Lucide 24×24 SVG geometry matching Desktop (`lucide-react`).
 */
import Svg, {
  Circle,
  Line,
  Path,
  Polyline,
  Rect,
} from 'react-native-svg';

export type IconName =
  | 'search'
  | 'pin'
  | 'smile'
  | 'paperclip'
  | 'image-play'
  | 'volume-2'
  | 'hash'
  | 'menu'
  | 'chevron-left'
  | 'chevron-right'
  | 'chevron-down'
  | 'more-horizontal'
  | 'reply'
  | 'pencil'
  | 'copy'
  | 'trash-2'
  | 'user-minus'
  | 'ban'
  | 'message-square'
  | 'users'
  | 'bell'
  | 'settings'
  | 'palette'
  | 'lock'
  | 'plus'
  | 'x'
  | 'check'
  | 'send'
  | 'folder'
  | 'shield'
  | 'key-round';

export interface IconProps {
  name: IconName;
  size?: number;
  color: string;
  strokeWidth?: number;
}

type SvgNode =
  | { tag: 'path'; d: string }
  | { tag: 'circle'; cx: number; cy: number; r: number }
  | { tag: 'line'; x1: number; y1: number; x2: number; y2: number }
  | { tag: 'polyline'; points: string }
  | {
      tag: 'rect';
      x: number;
      y: number;
      width: number;
      height: number;
      rx?: number;
      ry?: number;
    };

const ICON_PATHS: Readonly<Record<IconName, readonly SvgNode[]>> = {
  search: [
    { tag: 'circle', cx: 11, cy: 11, r: 8 },
    { tag: 'path', d: 'm21 21-4.3-4.3' },
  ],
  pin: [
    { tag: 'path', d: 'M12 17v5' },
    {
      tag: 'path',
      d: 'M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z',
    },
  ],
  smile: [
    { tag: 'circle', cx: 12, cy: 12, r: 10 },
    { tag: 'path', d: 'M8 14s1.5 2 4 2 4-2 4-2' },
    { tag: 'line', x1: 9, y1: 9, x2: 9.01, y2: 9 },
    { tag: 'line', x1: 15, y1: 9, x2: 15.01, y2: 9 },
  ],
  paperclip: [
    {
      tag: 'path',
      d: 'm21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48',
    },
  ],
  'image-play': [
    {
      tag: 'path',
      d: 'm11 16-5 5',
    },
    {
      tag: 'path',
      d: 'M11 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v6.5',
    },
    {
      tag: 'path',
      d: 'M15.765 22a.5.5 0 0 1-.765-.424V13.38a.5.5 0 0 1 .765-.424l5.878 3.674a1 1 0 0 1 0 1.696z',
    },
    { tag: 'circle', cx: 9, cy: 9, r: 2 },
  ],
  'volume-2': [
    {
      tag: 'path',
      d: 'M11 4.702a.705.705 0 0 0-1.203-.498L6.413 7.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416a1.4 1.4 0 0 1 .997.413l3.383 3.384A.705.705 0 0 0 11 19.298z',
    },
    { tag: 'path', d: 'M16 9a5 5 0 0 1 0 6' },
    { tag: 'path', d: 'M19.364 18.364a9 9 0 0 0 0-12.728' },
  ],
  hash: [
    { tag: 'line', x1: 4, y1: 9, x2: 20, y2: 9 },
    { tag: 'line', x1: 4, y1: 15, x2: 20, y2: 15 },
    { tag: 'line', x1: 10, y1: 3, x2: 8, y2: 21 },
    { tag: 'line', x1: 16, y1: 3, x2: 14, y2: 21 },
  ],
  menu: [
    { tag: 'line', x1: 4, y1: 12, x2: 20, y2: 12 },
    { tag: 'line', x1: 4, y1: 6, x2: 20, y2: 6 },
    { tag: 'line', x1: 4, y1: 18, x2: 20, y2: 18 },
  ],
  'chevron-left': [{ tag: 'path', d: 'm15 18-6-6 6-6' }],
  'chevron-right': [{ tag: 'path', d: 'm9 18 6-6-6-6' }],
  'chevron-down': [{ tag: 'path', d: 'm6 9 6 6 6-6' }],
  'more-horizontal': [
    { tag: 'circle', cx: 12, cy: 12, r: 1 },
    { tag: 'circle', cx: 19, cy: 12, r: 1 },
    { tag: 'circle', cx: 5, cy: 12, r: 1 },
  ],
  reply: [
    { tag: 'polyline', points: '9 17 4 12 9 7' },
    { tag: 'path', d: 'M20 18v-2a4 4 0 0 0-4-4H4' },
  ],
  pencil: [
    {
      tag: 'path',
      d: 'M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z',
    },
    { tag: 'path', d: 'm15 5 4 4' },
  ],
  copy: [
    { tag: 'rect', x: 8, y: 8, width: 14, height: 14, rx: 2, ry: 2 },
    {
      tag: 'path',
      d: 'M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2',
    },
  ],
  'trash-2': [
    { tag: 'path', d: 'M3 6h18' },
    { tag: 'path', d: 'M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6' },
    { tag: 'path', d: 'M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2' },
    { tag: 'line', x1: 10, y1: 11, x2: 10, y2: 17 },
    { tag: 'line', x1: 14, y1: 11, x2: 14, y2: 17 },
  ],
  'user-minus': [
    { tag: 'path', d: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2' },
    { tag: 'circle', cx: 9, cy: 7, r: 4 },
    { tag: 'line', x1: 22, y1: 11, x2: 16, y2: 11 },
  ],
  ban: [
    { tag: 'circle', cx: 12, cy: 12, r: 10 },
    { tag: 'path', d: 'm4.9 4.9 14.2 14.2' },
  ],
  'message-square': [
    {
      tag: 'path',
      d: 'M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z',
    },
  ],
  users: [
    { tag: 'path', d: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2' },
    { tag: 'circle', cx: 9, cy: 7, r: 4 },
    { tag: 'path', d: 'M22 21v-2a4 4 0 0 0-3-3.87' },
    { tag: 'path', d: 'M16 3.13a4 4 0 0 1 0 7.75' },
  ],
  bell: [
    { tag: 'path', d: 'M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9' },
    { tag: 'path', d: 'M10.3 21a1.94 1.94 0 0 0 3.4 0' },
  ],
  settings: [
    {
      tag: 'path',
      d: 'M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z',
    },
    { tag: 'circle', cx: 12, cy: 12, r: 3 },
  ],
  palette: [
    {
      tag: 'circle',
      cx: 13.5,
      cy: 6.5,
      r: 0.5,
    },
    {
      tag: 'circle',
      cx: 17.5,
      cy: 10.5,
      r: 0.5,
    },
    {
      tag: 'circle',
      cx: 8.5,
      cy: 7.5,
      r: 0.5,
    },
    {
      tag: 'circle',
      cx: 6.5,
      cy: 12.5,
      r: 0.5,
    },
    {
      tag: 'path',
      d: 'M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 12 2z',
    },
  ],
  lock: [
    { tag: 'rect', x: 3, y: 11, width: 18, height: 11, rx: 2, ry: 2 },
    { tag: 'path', d: 'M7 11V7a5 5 0 0 1 10 0v4' },
  ],
  plus: [
    { tag: 'path', d: 'M5 12h14' },
    { tag: 'path', d: 'M12 5v14' },
  ],
  x: [
    { tag: 'path', d: 'M18 6 6 18' },
    { tag: 'path', d: 'm6 6 12 12' },
  ],
  check: [{ tag: 'path', d: 'M20 6 9 17l-5-5' }],
  send: [
    {
      tag: 'path',
      d: 'M14.536 21.686a.5.5 0 0 0 .937-.024l6.5-19a.496.496 0 0 0-.635-.635l-19 6.5a.5.5 0 0 0-.024.937l7.93 3.18a2 2 0 0 1 1.112 1.11z',
    },
    { tag: 'path', d: 'm21.854 2.147-10.94 10.939' },
  ],
  folder: [
    {
      tag: 'path',
      d: 'M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z',
    },
  ],
  shield: [
    {
      tag: 'path',
      d: 'M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z',
    },
  ],
  'key-round': [
    {
      tag: 'path',
      d: 'M2.586 17.414A2 2 0 0 0 2 18.828V21a1 1 0 0 0 1 1h3a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h1a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h.172a2 2 0 0 0 1.414-.586l.814-.814a6.5 6.5 0 1 0-4-4z',
    },
    { tag: 'circle', cx: 16.5, cy: 7.5, r: 0.5 },
  ],
};

function renderNode(
  node: SvgNode,
  index: number,
  color: string,
  strokeWidth: number,
) {
  const key = `${node.tag}-${index}`;
  const common = {
    stroke: color,
    strokeWidth,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    fill: 'none',
  };
  switch (node.tag) {
    case 'path':
      return <Path key={key} d={node.d} {...common} />;
    case 'circle':
      return (
        <Circle
          key={key}
          cx={node.cx}
          cy={node.cy}
          r={node.r}
          {...common}
        />
      );
    case 'line':
      return (
        <Line
          key={key}
          x1={node.x1}
          y1={node.y1}
          x2={node.x2}
          y2={node.y2}
          {...common}
        />
      );
    case 'polyline':
      return <Polyline key={key} points={node.points} {...common} />;
    case 'rect':
      return (
        <Rect
          key={key}
          x={node.x}
          y={node.y}
          width={node.width}
          height={node.height}
          rx={node.rx}
          ry={node.ry}
          {...common}
        />
      );
  }
}

export function Icon({
  name,
  size = 20,
  color,
  strokeWidth = 2,
}: Readonly<IconProps>) {
  const nodes = ICON_PATHS[name];
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {nodes.map((node, index) => renderNode(node, index, color, strokeWidth))}
    </Svg>
  );
}
