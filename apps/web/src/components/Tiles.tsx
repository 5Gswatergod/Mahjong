import type { Meld, Tile } from "@taiwan-mahjong/shared";
import { useEffect, useState } from "react";
import { tileImagePath } from "../tileAssets";

export function TileBacks({ count, vertical }: { count: number; vertical?: boolean }) {
  return (
    <div className={vertical ? "tileBacks vertical" : "tileBacks"} aria-hidden="true">
      {Array.from({ length: count }).map((_, index) => (
        <span key={index} />
      ))}
    </div>
  );
}

export function TileButton({
  tile,
  disabled,
  highlighted,
  selected,
  drawn,
  actionHint,
  onClick
}: {
  tile: Tile;
  disabled?: boolean;
  highlighted?: boolean;
  selected?: boolean;
  drawn?: boolean;
  actionHint?: boolean;
  onClick?: () => void;
}) {
  const imagePath = tile.label === "暗" ? undefined : tileImagePath(tile);
  const className = [
    "tileButton",
    highlighted ? "highlighted" : "",
    selected ? "selected" : "",
    drawn ? "drawn" : "",
    actionHint ? "actionHint" : "",
    tile.red ? "redFive" : ""
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <button className={className} disabled={disabled} onClick={onClick} title={tile.label} aria-label={tile.label} aria-pressed={Boolean(selected)}>
      <TileFace tile={tile} imagePath={imagePath} />
    </button>
  );
}

export function MiniTile({ tile, flower }: { tile: Tile; flower?: boolean }) {
  const imagePath = tile.label === "暗" ? undefined : tileImagePath(tile);
  const className = ["miniTile", flower ? "flower" : "", tile.red ? "redFive" : ""].filter(Boolean).join(" ");

  return (
    <span className={className} role="img" title={tile.label} aria-label={tile.label}>
      <TileFace tile={tile} imagePath={imagePath} />
    </span>
  );
}

type ConcealedRevealMode = boolean | "all";

export function MeldTiles({ meld, revealConcealed }: { meld: Meld; revealConcealed?: ConcealedRevealMode }) {
  if (meld.concealed || meld.type === "concealedKong") {
    if (revealConcealed === "all" && meld.tiles.length > 0) {
      return (
        <span className="concealedMeld revealed" role="group" aria-label={`暗槓 ${meld.tiles[0]?.label ?? ""}`.trim()}>
          {meld.tiles.map((tile) => (
            <MiniTile key={`${meld.id}-${tile.id}`} tile={tile} />
          ))}
        </span>
      );
    }

    if (revealConcealed && meld.tiles[0]) {
      return (
        <span className="concealedMeld revealed" role="group" aria-label={`暗槓 ${meld.tiles[0].label}`}>
          <TileBacks count={1} />
          <MiniTile tile={meld.tiles[0]} />
          <TileBacks count={2} />
        </span>
      );
    }

    return (
      <span className="concealedMeld" role="img" aria-label="暗槓">
        <TileBacks count={meld.tiles.length} />
      </span>
    );
  }

  return (
    <>
      {meld.tiles.map((tile) => (
        <MiniTile key={`${meld.id}-${tile.id}`} tile={tile} />
      ))}
    </>
  );
}

function TileFace({ tile, imagePath }: { tile: Tile; imagePath: string | undefined }) {
  const [imageFailed, setImageFailed] = useState(false);

  useEffect(() => {
    setImageFailed(false);
  }, [imagePath]);

  if (!imagePath || imageFailed) {
    return <span className="tileFallback">{tile.label}</span>;
  }

  return <img className="tileImage" src={imagePath} alt="" draggable={false} onError={() => setImageFailed(true)} />;
}
