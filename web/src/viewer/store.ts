import { create } from 'zustand';
import type { Anchor } from '../api';

export interface Pin { id: string; label: string; anchor: Anchor }
export interface ModelInfo { triangles: number; loadMs: number; bytes: number; nodes: Set<string> }

/**
 * What the 3D view needs to know about the page around it.
 * The canvas reads only these values, so a comment, a new quote or a status change never re-renders the model.
 */
interface ReviewState {
  pins: Pin[];
  selected: string | null;
  draft: Anchor | null;
  explode: number;
  section: number | null; // 0..1 across the length of the model, or null when off
  fitRequest: number;
  benchmark: 'idle' | 'running' | { fps: number; slowest: number };
  info: ModelInfo | null;
  set: (patch: Partial<Omit<ReviewState, 'set'>>) => void;
}

const START = { pins: [], selected: null, draft: null, explode: 0, section: null, fitRequest: 0, benchmark: 'idle' as const, info: null };
export const useReview = create<ReviewState>((set) => ({ ...START, set }));
export const resetReview = () => useReview.setState(START);
