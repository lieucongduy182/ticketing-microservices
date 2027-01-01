export function Legend() {
  return (
    <ul className="seatmap-legend" aria-label="Legend">
      <li>
        <span className="seatmap-dot seat-available" /> Available
      </li>
      <li>
        <span className="seatmap-dot seat-selected" /> Selected
      </li>
      <li>
        <span className="seatmap-dot seat-mine" /> Your hold
      </li>
      <li>
        <span className="seatmap-dot seat-held" /> Held
      </li>
      <li>
        <span className="seatmap-dot seat-sold" /> Sold
      </li>
    </ul>
  );
}
