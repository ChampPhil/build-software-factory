/-- The step in `src/claims.js`: take one more only while there is room. -/
def nextCount (claimed limit : Nat) : Nat :=
  if claimed < limit then claimed + 1 else claimed

/-- However the count and the limit start, if the count is within the limit it still is afterwards. -/
theorem nextCount_within_limit (claimed limit : Nat) (h : claimed ≤ limit) :
    nextCount claimed limit ≤ limit := by
  unfold nextCount
  split <;> omega
