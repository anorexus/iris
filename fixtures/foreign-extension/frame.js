if (location.hash === '#slow') addEventListener('unload', () => { for (const t = Date.now(); Date.now() - t < 300; ); });
