# Blended ranking: verified and community memes in one ranking

Branch `feat/blended-ranking`. The verified bonus is `RANKING.verifiedBonus` in `src/config.ts`, set to **13** on 2026-12-06 by the owner's rule (smallest measured bonus that makes Merkel-Raute top-1 on the Merkel video and keeps at least 5 distinct memes on the lower-body video). See Measurements.

## Why

In real use (2026-12-06) visitors saw only verified memes, such as Hide the Pain Harold and Air Quotes, and never a community meme. The cause was verified-first ordering (option A in `docs/community-pack.md`): a community meme was searched only for a frame where no verified meme was eligible. Verified memes are eligible on most real poses, so the community pack almost never won.

## What changed

- **One ranking.** The verified catalog (personal memes included, as before) and the community pack compete on the same score. A scene candidate (two people) still competes as a verified meme.
- **Verified bonus, in ranking points only.** A verified meme gets `RANKING.verifiedBonus` points on top of its score; a community meme gets none. The score shown on screen is the true score and is unchanged.
- **Stabilizer.** Its margins (`minMargin` 5, `strongMargin` 12) compare ranking points, so the bonus also applies to switching. Its hold, cooldown, hit count and share (V2) are unchanged. With a bonus of 0 the comparisons equal the old ones.
- **Diversity (30 s).** Among candidates within 3 ranking points of the top, the first one not on screen in the last 30 s goes first. If the top is itself fresh, or no band-mate is, nothing moves. This only chooses the candidate; the stabilizer still decides whether the screen switches.
- **Personal-only search.** Unchanged: no community candidates.
- **Imgflip requests.** A community image is preloaded only for the top-ranked candidate. Earlier, a community image was preloaded for each of the top three when it was the only candidate. The Imgflip request count is measured below.

## Decision rule (written before any measurement; superseded by the owner's choice)

1. **Gate.** On the build, the fake-camera test passes (the first meme shown is Merkel-Raute), and in both 60-second runs on the Merkel fixture `merkel-raute` is the most frequently displayed meme.
2. **Candidates.** Bonus 3 and bonus 6. Bonus 0 is measured for reference but cannot be chosen, because the owner asked for a verified advantage.
3. **Choice.** The smaller of 3 and 6 that passes the gate. If neither passes, stop and report. The fake-camera test is not changed.
4. **Known limit, stated in advance.** The lower-body still fixture has no eligible verified meme, so the bonus cannot change its result. The bonus only matters on frames where a verified meme is eligible. Still-fixture numbers are reported, but they cannot choose the bonus.

**Superseded, 2026-12-06.** The owner first chose bonus 0 ("all memes equal") and then set this rule for the four values 0, 8, 13 and 16: the smallest bonus with Merkel-Raute top-1 on the Merkel video and at least 5 distinct memes on the lower-body video. Bonus 13 is the result. The fake-camera test keeps its top-1 expectation.

## Fixtures

Generated into the job folder with the commands used by the tests (not in the repository):

- Merkel: `public/samples/merkel-demo.webp`, 12 s, `scale=640:480` with padding, 15 fps (as in `tests/fake-camera-e2e.mjs`). Merkel-Raute pose, CC BY 3.0.
- Lower-body still: `public/samples/dab-demo.webp`, bottom 45% crop, 25 s, 15 fps (as in `tests/community-pack-e2e.mjs`). CC BY-SA 4.0. Not a neutral pose.

## Measurements

Build: the shipped code with 573 community memes (513 Imgflip, 60 memegen; `docs/community-pack.md`), diversity window 30 s, stabilizer V2. Each bonus value has its own build. Fixtures, logs and JSON are in the job folder, not in the repository. Each value has the fake-camera gate (first shown meme on the Merkel video) and two 60-second runs per fixture.

| bonus | gate: first shown | Merkel video: Merkel-Raute top-1 (samples, 2 runs) | Merkel video: Big Bird shown | Merkel video: community shown | lower-body: distinct memes (community / all) | lower-body: most repeated meme (share of samples) |
|---|---|---|---|---|---|---|
| 0 | fail: Big Bird And Mitt Romney | 0 / 120 | 100% | 99.3% | 7 / 7 | Adios, 53–57% |
| 8 | fail: Big Bird And Mitt Romney | 0 / 120 | 100% | 99.2% | 7 / 7 | Adios, 50–52% |
| **13** | **pass: Merkel-Raute** | **120 / 120** | 0% | 0% | 7 / 7 | Adios, 47–50% |
| 16 | pass: Merkel-Raute | 120 / 120 | 0% | 0% | 7 / 7 | Adios, 55–57% |

Merkel-Raute is first on the Merkel video at 13 and 16. Its lead is small. The final ranking snapshot of each run:

- **13:** Big Bird raw 91 (rank 91) and Merkel-Raute raw 78 (rank 91) in run 1, a tie that the stabilizer resolves in Merkel's favour. In run 2 Big Bird is 90 and Merkel-Raute ranks 91. Merkel's raw score was 78 in both runs. At 76 (seen at bonus 16) it would rank 89, below Big Bird. The lead is 0 to 1 ranking point, so Merkel-Raute holds the screen; it does not win the ranking by a clear margin.
- **16:** Merkel-Raute ranks 92 (raw 76) and 94 (raw 78), against Big Bird at 91. The lead is 1 to 3 points.
- **8:** Merkel-Raute ranks 86, behind Big Bird at 89–91 and Joseph Ducreux (memegen) at 87–88.

Other findings, at every bonus value:

- **Memegen was never on screen** in any of the 16 runs (0 of 960 samples). Joseph Ducreux (memegen) is 2nd to Big Bird on the Merkel video. The 5-point switch margin keeps the screen on Big Bird at 0 and 8.
- **Magnet check (Big Bird And Mitt Romney).** It is on screen in 100% of the Merkel-video samples at bonus 0 and 8, and in 0% of the lower-body samples. The owner's condition (above 40% on both videos) is not met, so the reference-signal report and the diversity-off comparison were not run. Its pack signals are handsOnKnees 0.85, kneeBend 0.76, legVisible 0.62 and shoulderTilt 0.17. At 13 and 16 the bonus removes it from the top on the Merkel pose.
- **Diversity** acted on 33–34% of Merkel-video frames at bonus 0. The screen did not change, because the band-mate was inside the switch margin.
- **Community share on the lower-body video** is 99% at every value; the bonus does not affect that fixture, which has no eligible verified meme.

## Limits

- Diversity under the margin. A band-mate within 3 points cannot replace the meme on screen, because the switch margin is 5 points. So the 30-second rule only changes which candidate wins when a switch is already due. Making the rule act on a held meme would change the stabilizer, which was not requested.
- Two fixtures are not the real-use case. The Merkel fixture is a verified pose where verified memes win. The still fixture has no eligible verified meme. The real-use case, a verified meme that is eligible but weaker than a community meme, is not on either fixture.
- Phone measurements are not done.
- **Bonus 13 is a narrow setting.** Merkel-Raute leads Big Bird by 0 to 1 ranking point on the Merkel pose. A slightly lower Merkel score would give Big Bird the top spot. Bonus 16 gives a 1–3 point lead. Both were measured on two runs each; the owner chose the rule's smallest value.
- **Accuracy of community matches is still untested.** Big Bird And Mitt Romney scores 90 on the Merkel pose, which is probably a false match. Only the owner can judge that.
