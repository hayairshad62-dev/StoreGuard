export function createEventBus() {
  const clientsByStore = new Map();

  function subscribe(storeId, userId, req, res) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no'
    });
    res.write(`event: connected\ndata: ${JSON.stringify({ storeId, timestamp: new Date().toISOString() })}\n\n`);

    const client = { storeId, userId, res };
    let set = clientsByStore.get(storeId);
    if (!set) {
      set = new Set();
      clientsByStore.set(storeId, set);
    }
    set.add(client);

    const keepAlive = setInterval(() => {
      if (res.destroyed || res.writableEnded) return;
      res.write(': ping\n\n');
    }, 25000);
    keepAlive.unref?.();

    const cleanup = () => {
      clearInterval(keepAlive);
      const s = clientsByStore.get(storeId);
      if (s) {
        s.delete(client);
        if (s.size === 0) clientsByStore.delete(storeId);
      }
    };

    req.on('close', cleanup);
    res.on('close', cleanup);
  }

  function publish(storeId, eventName, data) {
    const set = clientsByStore.get(storeId);
    if (!set || set.size === 0) return 0;
    const payload = `event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`;
    let sent = 0;
    for (const client of set) {
      if (!client.res.destroyed && !client.res.writableEnded) {
        client.res.write(payload);
        sent += 1;
      }
    }
    return sent;
  }

  function getClientCount(storeId) {
    return clientsByStore.get(storeId)?.size || 0;
  }

  function closeAll() {
    for (const set of clientsByStore.values()) {
      for (const client of set) {
        try {
          if (!client.res.destroyed && !client.res.writableEnded) {
            client.res.end();
          }
        } catch {
          // Ignore
        }
      }
    }
    clientsByStore.clear();
  }

  return {
    subscribe,
    publish,
    getClientCount,
    closeAll
  };
}
