// app/_layout.tsx
import React, { useEffect, useRef } from 'react';
import { AppState, AppStateStatus } from 'react-native';
import { Stack } from 'expo-router';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { io, Socket } from 'socket.io-client';
import { API_BASE_URL } from '../lib/api';

const SESSION_STORAGE_KEY = '@new_relation_user_session';
const PRESENCE_INTERVAL_MS = 60_000;

export default function RootLayout() {
  const socketRef = useRef<Socket | null>(null);
  const lastPingRef = useRef<number>(0);

  useEffect(() => {
    let active = true;

    const pingPresence = async () => {
      const now = Date.now();
      if (now - lastPingRef.current < PRESENCE_INTERVAL_MS) return;

      try {
        const stored = await AsyncStorage.getItem(SESSION_STORAGE_KEY);
        if (!stored) return;
        const session = JSON.parse(stored);
        if (!session?.access_token) return;

        lastPingRef.current = now;

        if (socketRef.current?.connected) {
          socketRef.current.emit('heartbeat');
        } else {
          await fetch(`${API_BASE_URL}/profile`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${session.access_token}`,
            },
            body: JSON.stringify({ action: 'get_me' }),
          });
        }
      } catch {
        // Ignorer
      }
    };

    const connectSocket = async () => {
      try {
        const stored = await AsyncStorage.getItem(SESSION_STORAGE_KEY);
        if (!stored || !active) return;
        const session = JSON.parse(stored);
        if (!session?.access_token) return;

        if (socketRef.current) {
          socketRef.current.disconnect();
        }

        const socket = io(API_BASE_URL, {
          auth: { token: session.access_token },
          transports: ['websocket', 'polling'],
        });

        socketRef.current = socket;
        lastPingRef.current = Date.now();
      } catch {
        // Ignorer
      }
    };

    connectSocket();

    const interval = setInterval(() => {
      pingPresence();
    }, PRESENCE_INTERVAL_MS);

    const sub = AppState.addEventListener('change', (state: AppStateStatus) => {
      if (state === 'active') {
        pingPresence();
      }
    });

    return () => {
      active = false;
      clearInterval(interval);
      sub.remove();
      socketRef.current?.disconnect();
      socketRef.current = null;
    };
  }, []);

  return <Stack screenOptions={{ headerShown: false }} />;
}
