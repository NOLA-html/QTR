import React, { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { X, ZoomIn } from 'lucide-react';
import { isVerifiedNonPlaceholderImage } from '../data/builderCatalog.ts';

interface ProductImageWithPreviewProps {
  src?: string | null;
  undersideSrc?: string | null;
  alt: string;
  name: string;
  category?: string;
  specs?: Record<string, string>;
  className?: string;
  thumbnailClassName?: string;
}

export const ProductImageWithPreview: React.FC<ProductImageWithPreviewProps> = ({
  src,
  undersideSrc,
  alt,
  name,
  category,
  specs,
  className = '',
  thumbnailClassName = 'w-12 h-12 object-contain rounded-md'
}) => {
  const [imageError, setImageError] = useState(false);
  const [undersideError, setUndersideError] = useState(false);
  const [activeView, setActiveView] = useState<'top' | 'underside'>('top');
  const [isHovered, setIsHovered] = useState(false);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number; placeAbove: boolean } | null>(null);
  const triggerRef = React.useRef<HTMLDivElement>(null);

  useEffect(() => {
    setImageError(false);
    setUndersideError(false);
    setActiveView('top');
  }, [src, undersideSrc]);

  useEffect(() => {
    if (!isModalOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsModalOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isModalOpen]);

  // Strict Zero-Placeholder Enforcement:
  // If image URL is missing, broken, or not a verified product photo, render nothing on customer pages.
  if (imageError || !isVerifiedNonPlaceholderImage(src)) {
    return null;
  }

  const validSrc = src as string;
  const hasVerifiedUnderside = !undersideError && isVerifiedNonPlaceholderImage(undersideSrc);
  const modalImageSrc = activeView === 'underside' && hasVerifiedUnderside ? (undersideSrc as string) : validSrc;

  const handleMouseEnter = () => {
    if (window.innerWidth < 1024) return;
    if (triggerRef.current) {
      const rect = triggerRef.current.getBoundingClientRect();
      const placeAbove = rect.bottom + 260 > window.innerHeight;
      setCoords({
        top: placeAbove ? Math.max(10, rect.top - 260) : rect.bottom + 8,
        left: Math.min(window.innerWidth - 280, Math.max(16, rect.left - 100)),
        placeAbove
      });
      setIsHovered(true);
    }
  };

  const handleMouseLeave = () => {
    setIsHovered(false);
  };

  const handleClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    setActiveView('top');
    setIsModalOpen(true);
    setIsHovered(false);
  };

  return (
    <>
      <div
        ref={triggerRef}
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
        onClick={handleClick}
        className={`relative group/img cursor-zoom-in inline-block shrink-0 overflow-hidden rounded-md border border-slate-200 bg-white ${className}`}
        title={`Hover to zoom or click/tap to inspect ${name}`}
      >
        <img
          src={validSrc}
          alt={alt}
          onError={() => setImageError(true)}
          className={`${thumbnailClassName} border-0 transition-transform duration-300 ease-out group-hover/img:scale-150 motion-reduce:transform-none bg-white`}
        />

        <div className="absolute inset-0 bg-navy/5 opacity-0 group-hover/img:opacity-100 transition-opacity flex items-end justify-end p-1 pointer-events-none">
          <span className="rounded bg-white/90 p-0.5 shadow-sm border border-slate-200">
            <ZoomIn className="w-3 h-3 text-navy" />
          </span>
        </div>
      </div>

      {isHovered && coords && typeof document !== 'undefined' && createPortal(
        <div
          style={{ top: coords.top, left: coords.left }}
          className="fixed z-[100] w-72 bg-white border border-slate-200 text-navy rounded-md shadow-xl p-3 pointer-events-none transition-all duration-150"
        >
          <div className="w-full h-48 bg-white rounded border border-slate-200 overflow-hidden flex items-center justify-center mb-2.5">
            <img
              src={validSrc}
              alt={alt}
              className="w-full h-full object-contain p-2 bg-white transition-transform duration-300 scale-110 motion-reduce:transform-none"
            />
          </div>
          <div className="flex items-center justify-between gap-2">
            <div className="text-[12.5px] font-bold text-navy truncate">{name}</div>
            {hasVerifiedUnderside && (
              <span className="shrink-0 rounded bg-sky-50 px-1.5 py-0.5 text-[9.5px] font-semibold text-brand-blue">
                2 views
              </span>
            )}
          </div>
          {category && (
            <div className="text-[10px] uppercase font-semibold text-brand-blue tracking-wider mt-0.5">
              {category}
            </div>
          )}
          {specs && Object.keys(specs).length > 0 && (
            <div className="text-[10.5px] text-slate-600 mt-1.5 space-y-0.5 border-t border-slate-100 pt-1.5">
              {Object.entries(specs).slice(0, 2).map(([k, v]) => (
                <div key={k} className="truncate">
                  <span className="text-slate-400">{k}:</span> {v}
                </div>
              ))}
            </div>
          )}
        </div>,
        document.body
      )}

      {isModalOpen && typeof document !== 'undefined' && createPortal(
        <div
          onClick={() => setIsModalOpen(false)}
          className="fixed inset-0 z-[120] bg-navy/80 backdrop-blur-sm flex items-center justify-center p-4 sm:p-6"
          role="dialog"
          aria-modal="true"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white border border-slate-200 text-navy rounded-md max-w-lg w-full p-6 shadow-2xl space-y-4 relative overflow-hidden"
          >
            <button
              type="button"
              onClick={() => setIsModalOpen(false)}
              className="absolute top-4 right-4 p-2 text-slate-400 hover:text-navy hover:bg-slate-100 rounded-md transition-colors z-10"
              aria-label="Close preview"
            >
              <X className="w-5 h-5" />
            </button>

            <div className="group/modalimg w-full h-64 sm:h-72 bg-white rounded-md border border-slate-200 flex items-center justify-center p-4 overflow-hidden">
              <img
                src={modalImageSrc}
                alt={activeView === 'underside' ? `${alt} (Underside)` : alt}
                onError={() => {
                  if (activeView === 'underside') {
                    setUndersideError(true);
                    setActiveView('top');
                  }
                }}
                className="max-h-full max-w-full object-contain bg-white transition-transform duration-300 ease-out group-hover/modalimg:scale-125 motion-reduce:transform-none"
              />
            </div>

            {hasVerifiedUnderside && (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setActiveView('top')}
                  className={`rounded border px-3 py-1 text-[11.5px] font-semibold transition ${
                    activeView === 'top'
                      ? 'border-navy bg-navy text-white'
                      : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  Top view
                </button>
                <button
                  type="button"
                  onClick={() => setActiveView('underside')}
                  className={`rounded border px-3 py-1 text-[11.5px] font-semibold transition ${
                    activeView === 'underside'
                      ? 'border-navy bg-navy text-white'
                      : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  Underside
                </button>
              </div>
            )}

            <div>
              {category && (
                <span className="text-[10.5px] font-semibold uppercase tracking-wider text-brand-blue">
                  {category}
                </span>
              )}
              <h3 className="font-heading text-[18px] font-bold text-navy mt-0.5">{name}</h3>
            </div>

            {specs && Object.keys(specs).length > 0 && (
              <div className="grid grid-cols-2 gap-2 text-[12px] border-t border-slate-200 pt-3">
                {Object.entries(specs).slice(0, 6).map(([k, v]) => (
                  <div key={k} className="bg-slate-50 p-2 rounded border border-slate-200">
                    <span className="text-[10px] text-slate-500 block uppercase font-semibold">{k}</span>
                    <span className="text-navy font-medium truncate block">{v}</span>
                  </div>
                ))}
              </div>
            )}

            <div className="pt-2 flex justify-end">
              <button
                type="button"
                onClick={() => setIsModalOpen(false)}
                className="w-full sm:w-auto px-5 py-2.5 rounded-md font-semibold text-[13px] bg-navy hover:bg-navy-800 text-white transition-colors"
              >
                Close Preview
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}
    </>
  );
};
