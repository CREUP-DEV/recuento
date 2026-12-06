try {
  // @ts-expect-error -- the server bundle only exists inside the image
  await import('/app/.output/server/index.mjs')
} catch (err) {
  console.error('Failed to start server:', err)
  process.exit(1)
}
