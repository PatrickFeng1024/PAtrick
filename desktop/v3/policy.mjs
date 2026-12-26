export function trusted(sender, frame, main, url) {
  return (
    !!main && sender === main && frame === main.mainFrame && frame?.url === url
  );
}
export function capabilities(platform, encrypted, backend) {
  return {
    platform,
    secure:
      encrypted &&
      (platform !== "linux" || (!!backend && backend !== "basic_text")),
  };
}
