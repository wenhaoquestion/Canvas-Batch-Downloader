export function formatFileSize(size: number | null | undefined): string {
  if (typeof size !== "number" || !Number.isFinite(size) || size < 0) {
    return "Unknown size";
  }

  if (size === 0) {
    return "0 B";
  }

  const units = ["B", "KB", "MB", "GB", "TB"];
  const index = Math.min(Math.floor(Math.log(size) / Math.log(1024)), units.length - 1);
  const value = size / 1024 ** index;
  const precision = value >= 10 || index === 0 || Number.isInteger(value) ? 0 : 1;
  return `${value.toFixed(precision)} ${units[index]}`;
}
