import { useEffect, useState } from 'react';
import { queryClient } from './api';

type Topic = 'rfqs' | 'quotes' | 'comments' | 'suppliers' | 'clock' | 'audit' | 'notifications';

/** Which stored answers are out of date after each signal. The second part of a key is the RFQ. */
const STALE: Record<Topic, string[]> = {
  rfqs: ['rfqs', 'rfq'], quotes: ['quotes', 'rfqs'], comments: ['comments'], suppliers: ['suppliers', 'company'], clock: ['clock'], audit: ['audit'], notifications: ['notifications'],
};

/** Keeps open screens up to date. A signal says only what changed; the data comes from the normal, access-checked API. */
export function useLive(): boolean {
  const [connected, setConnected] = useState(false);
  useEffect(() => {
    let socket: WebSocket;
    let timer: number;
    let tries = 0;
    let closed = false;
    const connect = () => {
      socket = new WebSocket(`${location.origin.replace(/^http/, 'ws')}/api/live`);
      socket.onopen = () => {
        setConnected(true);
        if (tries > 0) void queryClient.invalidateQueries(); // signals may have been missed while disconnected
        tries = 0;
      };
      socket.onmessage = (event) => {
        const { topic, rfqId } = JSON.parse(event.data) as { topic: Topic; rfqId?: string };
        for (const key of STALE[topic]) {
          const perRfq = rfqId && ['rfq', 'quotes', 'comments'].includes(key);
          void queryClient.invalidateQueries({ queryKey: perRfq ? [key, rfqId] : [key] });
        }
      };
      socket.onclose = () => {
        setConnected(false);
        if (!closed) timer = window.setTimeout(connect, Math.min(15_000, 500 * 2 ** tries++));
      };
    };
    connect();
    return () => {
      closed = true;
      clearTimeout(timer);
      socket.close();
    };
  }, []);
  return connected;
}
