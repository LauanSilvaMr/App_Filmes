import React, { useState } from 'react';
import { Film } from 'lucide-react';

interface MediaImageProps {
  src?: string;
  alt: string;
  className?: string;
  fallbackTitle?: string;
  fallbackSubtitle?: string;
  priority?: boolean;
}

export const MediaImage: React.FC<MediaImageProps> = ({
  src,
  alt,
  className = '',
  fallbackTitle,
  fallbackSubtitle,
  priority = false,
}) => {
  const [failed, setFailed] = useState(false);

  if (!src || failed) {
    return (
      <div
        className={`relative flex flex-col items-center justify-center bg-gradient-to-br from-[#1B202B] via-[#141821] to-[#0D1017] text-center p-4 select-none ${className}`}
        aria-label={alt}
      >
        <Film className="w-7 h-7 text-[#7755FF]/70 mb-2 shrink-0" />
        <span className="font-display text-xs font-semibold text-[#FFFFFF]/90 line-clamp-2 max-w-[90%]">
          {fallbackTitle || alt}
        </span>
        {fallbackSubtitle && (
          <span className="text-[11px] text-[#777F91] mt-1 line-clamp-1">{fallbackSubtitle}</span>
        )}
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      loading={priority ? 'eager' : 'lazy'}
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className={`object-cover bg-[#141821] ${className}`}
    />
  );
};
