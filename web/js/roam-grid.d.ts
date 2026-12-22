// Types for roam-grid.js, so the TypeScript tests can check it.
export interface Rect { x: number; y: number; w: number; h: number }
export interface Spot { c: number; r: number }
export interface Point { x: number; y: number }
export interface Grid {
  cols: number;
  rows: number;
  cell: number;
  body: number;
  blocked: Uint8Array;
  spots: Uint8Array;
  room: Uint32Array;
}
export const CELL: number;
export const BODY: number;
export const MARGIN: number;
export function buildGrid(width: number, height: number, rects: Rect[], opts?: { cell?: number; margin?: number; body?: number }): Grid;
export function freeAt(g: Grid, x: number, y: number): boolean;
export function nearestSpot(g: Grid, x: number, y: number, minRoom?: number): Spot | null;
export function findPath(g: Grid, from: Spot, to: Spot): Spot[] | null;
export function randomSpot(g: Grid, from: Spot, max?: number, random?: () => number): Spot | null;
export function anySpot(g: Grid, random?: () => number, within?: { x0: number; y0: number; x1: number; y1: number } | null): Spot | null;
export function sweepClear(rects: Rect[], a: Point, b: Point, size?: number): boolean;
