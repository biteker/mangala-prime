import React, { useEffect, useRef } from 'react';
import 'pixi.js/unsafe-eval';
import * as PIXI from 'pixi.js';
import { MangalaBoard } from './MangalaBoard';

export interface PlayerInfo {
  name: string;
  elo: number;
}

export interface LastMoveDetails {
  startPit: number;
  steps: number[];
  nextState: number[];
}

interface MangalaReactBoardProps {
  boardState: number[];
  isMyTurn: boolean;
  clickablePits: number[];
  p1Info: PlayerInfo;
  p2Info: PlayerInfo;
  lastMove?: LastMoveDetails | null;
  yourColor?: number | null;
  forceSyncNonce?: number;
  onPitClicked?: (pitIndex: number) => void;
  onAnimationComplete?: () => void;
}

const arraysEqual = (a: number[], b: number[]): boolean => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
};

export const MangalaReactBoard: React.FC<MangalaReactBoardProps> = ({
  boardState,
  isMyTurn,
  clickablePits,
  p1Info,
  p2Info,
  lastMove = null,
  yourColor = 0,
  forceSyncNonce = 0,
  onPitClicked,
  onAnimationComplete
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const boardRef = useRef<MangalaBoard | null>(null);
  const appRef = useRef<PIXI.Application | null>(null);

  const onPitClickedRef = useRef(onPitClicked);
  const onAnimationCompleteRef = useRef(onAnimationComplete);
  const latestPropsRef = useRef({
    boardState,
    isMyTurn,
    clickablePits,
    p1Info,
    p2Info,
    lastMove,
    yourColor,
  });

  useEffect(() => {
    latestPropsRef.current = {
      boardState,
      isMyTurn,
      clickablePits,
      p1Info,
      p2Info,
      lastMove,
      yourColor,
    };
  }, [boardState, isMyTurn, clickablePits, p1Info, p2Info, lastMove, yourColor]);

  useEffect(() => {
    onPitClickedRef.current = onPitClicked;
    onAnimationCompleteRef.current = onAnimationComplete;
  }, [onPitClicked, onAnimationComplete]);

  // 1. Initial mounting of PixiJS Application
  useEffect(() => {
    let app: PIXI.Application | null = null;
    let board: MangalaBoard | null = null;
    let isDestroyed = false;

    const handleResize = () => {
      if (app && board && containerRef.current) {
        const w = containerRef.current.clientWidth;
        const h = containerRef.current.clientHeight;
        board.resize(w, h);
      }
    };

    const handleResizeWithDelay = () => {
      handleResize();
      setTimeout(handleResize, 100);
      setTimeout(handleResize, 300);
      setTimeout(handleResize, 600);
    };

    const init = async () => {
      const newApp = new PIXI.Application();
      await newApp.init({
        antialias: true,
        backgroundAlpha: 0, // Transparent background so container background handles wooden aesthetics
        resizeTo: containerRef.current || undefined
      });

      if (isDestroyed) {
        try {
          newApp.destroy(true, { children: true });
        } catch (e) {
          console.warn("Failed to destroy Pixi application on early unmount:", e);
        }
        return;
      }

      app = newApp;

      // Add to HTML Container
      if (containerRef.current) {
        containerRef.current.innerHTML = ''; // Clear existing
        containerRef.current.appendChild(app.canvas);
      }

      const latest = latestPropsRef.current;

      // Initialize the Board container using latest props
      board = new MangalaBoard(latest.yourColor ?? 0);
      app.stage.addChild(board);

      // Store references
      boardRef.current = board;
      appRef.current = app;

      // Event handlers
      board.onPitClicked = (idx) => {
        if (onPitClickedRef.current) onPitClickedRef.current(idx);
      };

      board.onAnimationComplete = () => {
        if (onAnimationCompleteRef.current) onAnimationCompleteRef.current();
      };

      // Sync latest data after async init
      board.setPlayerInfo(latest.p1Info, latest.p2Info);
      board.setInteractive(latest.isMyTurn, latest.clickablePits);

      if (latest.lastMove && arraysEqual(latest.lastMove.nextState, latest.boardState)) {
        board.updateBoardState(latest.boardState, {
          startPit: latest.lastMove.startPit,
          steps: latest.lastMove.steps,
        });
      } else {
        board.initializeBoard(latest.boardState);
        onAnimationCompleteRef.current?.();
      }

      // Responsive Resize
      handleResizeWithDelay();
      window.addEventListener('resize', handleResizeWithDelay);
    };

    void init();

    return () => {
      isDestroyed = true;
      window.removeEventListener('resize', handleResizeWithDelay);
      if (board) {
        try {
          board.destroy({ children: true });
        } catch (e) {
          console.warn("Failed to destroy MangalaBoard on unmount:", e);
        }
      }
      if (app) {
        try {
          app.destroy(true, { children: true });
        } catch (e) {
          console.warn("Failed to destroy Pixi application on unmount:", e);
        }
      }
      boardRef.current = null;
      appRef.current = null;
    };
  }, []);

  // 2. React to Perspective / Player Info changes without recreating WebGL
  useEffect(() => {
    if (!boardRef.current) return;
    boardRef.current.setPerspective(yourColor ?? 0);
    boardRef.current.setPlayerInfo(p1Info, p2Info);
  }, [yourColor, p1Info, p2Info]);

  // 3. React to Board State changes
  useEffect(() => {
    if (!boardRef.current) return;

    if (lastMove && arraysEqual(lastMove.nextState, boardState)) {
      boardRef.current.updateBoardState(boardState, {
        startPit: lastMove.startPit,
        steps: lastMove.steps
      });
    } else {
      boardRef.current.updateBoardState(boardState);
    }
  }, [boardState, lastMove]);

  // 4. React to forceSync signal from Watchdog
  useEffect(() => {
    if (!boardRef.current || forceSyncNonce === 0) return;
    boardRef.current.forceSync(latestPropsRef.current.boardState);
  }, [forceSyncNonce]);

  // 5. React to Turn / Interactive clickable pits changes
  useEffect(() => {
    if (!boardRef.current) return;
    boardRef.current.setInteractive(isMyTurn, clickablePits);
  }, [isMyTurn, clickablePits]);

  return (
    <div 
      ref={containerRef} 
      className="mangala-board-canvas-container"
      style={{ 
        position: 'relative',
        overflow: 'hidden'
      }} 
    />
  );
};
