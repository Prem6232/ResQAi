import { useState } from "react";

export function useMediaUploader() {
  const [files, setFiles] = useState<File[]>([]);
  const addFiles = (incoming: File[]) => {
    if (!incoming.length) return;
    setFiles((prev) => {
      const existingNames = new Set(prev.map((x) => x.name));
      const unique = incoming.filter((f) => !existingNames.has(f.name));
      return [...prev, ...unique].slice(0, 4);
    });
  };
  const add = (list: FileList | null) => {
    if (!list) return;
    addFiles(Array.from(list));
  };
  const remove = (name: string) => setFiles((f) => f.filter((x) => x.name !== name));
  return { files, add, addFiles, remove };
}
