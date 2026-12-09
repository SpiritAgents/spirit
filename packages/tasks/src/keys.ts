export function taskKey(fileAbsPath: string, label: string): string {
  return `${fileAbsPath}#${label}`;
}

export function taskKeyWithInstance(key: string, instance: number): string {
  return instance > 1 ? `${key}|${instance}` : key;
}
