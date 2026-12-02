import { useState, type DragEvent } from "react";

export interface DropZone {
  dragOver: boolean;
  onDragOver: (event: DragEvent) => void;
  onDragLeave: () => void;
  onDrop: (event: DragEvent) => void;
}

export function useDropZone(onFile: (file: File | undefined) => void) {
  const [dragOver, setDragOver] = useState(false);
  const zone: DropZone = {
    dragOver,
    onDragOver: (event) => {
      event.preventDefault();
      if (!dragOver) setDragOver(true);
    },
    onDragLeave: () => setDragOver(false),
    onDrop: (event) => {
      event.preventDefault();
      setDragOver(false);
      onFile(event.dataTransfer?.files?.[0]);
    },
  };
  return { zone, endDrag: () => setDragOver(false) };
}
