# Reach floor: selection rule (written before any floor is measured)

Candidates: floor 1 (factor off, baseline), 0.6, 0.5, 0.4, 0.3.
Selection suites (owner): augmented self-match, holdout (9 clips), self-match (25). Third-set is reporting only.
Merkel fixture gate is NOT used for selection; it is run after the choice.

A candidate floor is ELIGIBLE only if, against the floor-1 baseline on the same build:
1. holdout MRR is not lower;
2. self-match top-1 is not lower (v2);
3. augmented self-match top-1 (default index, all widths) is not lower;
4. no holdout clip that is top-1 correct at baseline becomes wrong (any flip = not eligible; owner decides).

CHOICE: the lowest eligible floor. If no candidate is eligible, keep floor 1 and report.
Numeric targets (augmented top-1 >= 90%) are reported, not used to choose.
Holdout has 9 clips: differences of one clip are reported clip by clip, not interpreted as significant.
