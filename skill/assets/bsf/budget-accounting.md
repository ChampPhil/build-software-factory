---
safe-outputs:
  steps:
    - name: Read the trusted factory runner
      uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4
      with:
        ref: ${{ github.event.repository.default_branch }}
        path: .factory-budget-runner
        sparse-checkout: .factory/bin
        sparse-checkout-cone-mode: false
        persist-credentials: false
    - name: Check the credentials used to record spend
      env:
        HAS_APP_ID: ${{ vars.FACTORY_APP_CLIENT_ID != '' }}
        HAS_APP_KEY: ${{ secrets.FACTORY_APP_PRIVATE_KEY != '' }}
      run: .factory-budget-runner/.factory/bin/bsf credentials check --need app
    - name: Mint a token to record spend
      id: budget-token
      uses: actions/create-github-app-token@d72941d797fd3113feb6b93fd0dec494b13a2547 # v1
      with:
        app-id: ${{ vars.FACTORY_APP_CLIENT_ID }}
        private-key: ${{ secrets.FACTORY_APP_PRIVATE_KEY }}
        owner: ${{ github.repository_owner }}
        repositories: ${{ github.event.repository.name }}
        permission-contents: write
        permission-actions: read
    - name: Read the measured spend
      uses: actions/download-artifact@d3f86a106a0bac45b974a628896c90dbdf5c8093 # v4
      continue-on-error: true
      with:
        name: budget-${{ inputs.budget_key }}
        path: ${{ runner.temp }}/bsf-budget
    - name: Record the measured spend
      env:
        GH_TOKEN: ${{ steps.budget-token.outputs.token }}
        KEY: ${{ inputs.budget_key }}
        DETECTION_AIC: ${{ needs.detection.outputs.aic }}
        BSF_RATE_LIMIT_WAIT_SEC: '600'
      run: .factory-budget-runner/.factory/bin/bsf budget settle --key "$KEY" --measured "$RUNNER_TEMP/bsf-budget/measure.json" --detection-aic "$DETECTION_AIC"
    - name: Remove the temporary factory runner
      run: rm -rf .factory-budget-runner
---
