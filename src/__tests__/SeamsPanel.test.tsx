import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { SeamsPanel } from "../components/SeamsPanel";

it("edits the captured frame behind a seam, not the seam's position in the list", () => {
  const onNudgeSeam = vi.fn();
  const onDropFrame = vi.fn();
  render(
    <SeamsPanel
      open
      seamYs={[300, 480]}
      seamFrames={[2, 4]}
      gaps={[]}
      meta={{ total_frames: 5, dropped_indices: [], overlap_nudges: { 4: 8 } }}
      onJumpToSeam={vi.fn()}
      onNudgeSeam={onNudgeSeam}
      onDropFrame={onDropFrame}
      onResetAll={vi.fn()}
      onClose={vi.fn()}
    />,
  );
  expect(screen.getByText("480px (+8)")).toBeInTheDocument();
  fireEvent.click(screen.getByLabelText("Increase overlap for seam 2"));
  expect(onNudgeSeam).toHaveBeenCalledWith(4, 4);
  fireEvent.click(screen.getByLabelText("Drop frame at seam 1"));
  expect(onDropFrame).toHaveBeenCalledWith(2);
});
