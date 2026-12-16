export function Icon({ name, className = '', filled = false, label }: { name: string; className?: string; filled?: boolean; label?: string }) {
  return (
    <span className={`icon ${className}`} style={filled ? { fontVariationSettings: '"FILL" 1' } : undefined} aria-hidden={label ? undefined : true} aria-label={label} role={label ? 'img' : undefined}>
      {name}
    </span>
  );
}
