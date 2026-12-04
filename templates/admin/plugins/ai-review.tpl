<div class="ai-review ai-review-admin d-flex flex-column gap-3 px-lg-4">
	<header class="d-flex border-bottom py-2 m-0 sticky-top acp-page-main-header align-items-center justify-content-between flex-wrap gap-2">
		<h1 class="h4 fw-bold tracking-tight mb-0" id="ai-review-title">{{tx("ai-review:title")}}</h1>
		<div class="d-flex align-items-center gap-2 flex-wrap">
			<a class="btn btn-light btn-sm text-nowrap" href="{relative_path}/ai-review">{{tx("ai-review:pending-reviews")}}</a>
			<button class="btn btn-primary btn-sm fw-semibold ff-secondary text-nowrap" type="submit" form="ai-review-settings" disabled>{{tx("ai-review:save")}}</button>
		</div>
	</header>

	{{{ if !historyEnabled }}}
	<div class="alert alert-warning mb-0 d-flex flex-wrap align-items-center justify-content-between gap-2" role="alert">
		<span>{{tx("ai-review:history-warning")}}</span>
		<a class="alert-link text-nowrap" href="{relative_path}/admin/settings/post">{{tx("ai-review:history-settings")}}</a>
	</div>
	{{{ end }}}

	<section class="card mb-0" aria-labelledby="ai-health">
		<div class="card-body py-3">
			<h2 class="h6 fw-bold text-muted mb-3" id="ai-health">{{tx("ai-review:recent-health")}}</h2>
			<dl class="row g-3 mb-0 ai-review-stats">
				<div class="col-4">
					<dt class="small text-muted fw-normal">{{tx("ai-review:error-rate")}}</dt>
					<dd class="fs-4 fw-semibold mb-0 text-tabular">{stats.errorRate}</dd>
				</div>
				<div class="col-4">
					<dt class="small text-muted fw-normal">{{tx("ai-review:requests")}}</dt>
					<dd class="fs-4 fw-semibold mb-0 text-tabular">{stats.total}</dd>
				</div>
				<div class="col-4">
					<dt class="small text-muted fw-normal">{{tx("ai-review:errors")}}</dt>
					<dd class="fs-4 fw-semibold mb-0 text-tabular">{stats.errors}</dd>
				</div>
			</dl>
		</div>
	</section>

	<form id="ai-review-settings" method="post" aria-labelledby="ai-review-title">
		<noscript><div class="alert alert-info">{{tx("ai-review:settings-noscript")}}</div></noscript>
		<div data-save-error class="alert alert-danger" role="alert" tabindex="-1" hidden></div>

		<div class="row g-3">
			<div class="col-12 col-xl-6 d-flex flex-column gap-3">
				<fieldset class="card mb-0">
					<div class="card-header"><legend class="h6 fw-bold mb-0">{{tx("ai-review:provider")}}</legend></div>
					<div class="card-body">
						<div class="mb-3">
							<label class="form-label" for="ai-endpoint">{{tx("ai-review:setting-endpoint")}}</label>
							<input class="form-control form-control-sm" id="ai-endpoint" name="endpoint" type="url" value="{settings.endpoint}" autocapitalize="none" spellcheck="false" aria-describedby="ai-endpoint-help">
							<div class="form-text" id="ai-endpoint-help">{{tx("ai-review:help-endpoint")}}</div>
						</div>
						<div class="row g-3 mb-3">
							<div class="col-sm-8">
								<label class="form-label" for="ai-model">{{tx("ai-review:setting-model")}}</label>
								<input class="form-control form-control-sm" id="ai-model" name="model" type="text" value="{settings.model}" autocapitalize="none" spellcheck="false" aria-describedby="ai-model-help">
								<div class="form-text" id="ai-model-help">{{tx("ai-review:help-model")}}</div>
							</div>
							<div class="col-sm-4">
								<label class="form-label" for="ai-promptVersion">{{tx("ai-review:setting-promptVersion")}}</label>
								<input class="form-control form-control-sm" id="ai-promptVersion" name="promptVersion" type="text" value="{settings.promptVersion}" autocapitalize="none" spellcheck="false" aria-describedby="ai-promptVersion-help">
								<div class="form-text" id="ai-promptVersion-help">{{tx("ai-review:help-promptVersion")}}</div>
							</div>
						</div>
						<div class="mb-2">
							<label class="form-label" for="ai-apiKey">{{tx("ai-review:setting-apiKey")}}</label>
							<input class="form-control form-control-sm" id="ai-apiKey" name="apiKey" type="password" autocomplete="new-password" aria-describedby="ai-apiKey-help">
							<div class="form-text" id="ai-apiKey-help">{{tx("ai-review:help-apiKey")}}</div>
						</div>
						<p data-api-key-status class="small text-secondary mb-2">{{{ if settings.apiKeyConfigured }}}{{tx("ai-review:key-configured")}}{{{ else }}}{{tx("ai-review:key-empty")}}{{{ end }}}</p>
						<div class="form-check form-switch mb-0">
							<input class="form-check-input" type="checkbox" id="ai-clearApiKey" name="clearApiKey">
							<label class="form-check-label" for="ai-clearApiKey">{{tx("ai-review:clear-key")}}</label>
						</div>
					</div>
				</fieldset>

				<fieldset class="card mb-0">
					<div class="card-header"><legend class="h6 fw-bold mb-0">{{tx("ai-review:scope")}}</legend></div>
					<div class="card-body">
						<div class="mb-3">
							<label class="form-label" for="ai-exemptGroups">{{tx("ai-review:setting-exemptGroups")}}</label>
							<input class="form-control form-control-sm" id="ai-exemptGroups" name="exemptGroups" type="text" value="{settings.exemptGroups}" aria-describedby="ai-exemptGroups-help">
							<div class="form-text" id="ai-exemptGroups-help">{{tx("ai-review:help-exemptGroups")}}</div>
						</div>
						<div class="row g-3 mb-3">
							<div class="col-sm-6">
								<label class="form-label" for="ai-newPostCids">{{tx("ai-review:setting-newPostCids")}}</label>
								<input class="form-control form-control-sm" id="ai-newPostCids" name="newPostCids" type="text" value="{settings.newPostCids}" aria-describedby="ai-newPostCids-help">
								<div class="form-text" id="ai-newPostCids-help">{{tx("ai-review:help-newPostCids")}}</div>
							</div>
							<div class="col-sm-6">
								<label class="form-label" for="ai-editCids">{{tx("ai-review:setting-editCids")}}</label>
								<input class="form-control form-control-sm" id="ai-editCids" name="editCids" type="text" value="{settings.editCids}" aria-describedby="ai-editCids-help">
								<div class="form-text" id="ai-editCids-help">{{tx("ai-review:help-editCids")}}</div>
							</div>
						</div>
						<div class="form-check form-switch mb-1">
							<input class="form-check-input" type="checkbox" id="ai-reviewRemote" name="reviewRemote" {{{ if settings.reviewRemote }}}checked{{{ end }}}>
							<label class="form-check-label" for="ai-reviewRemote">{{tx("ai-review:setting-reviewRemote")}}</label>
						</div>
						<p class="form-text mb-0">{{tx("ai-review:remote-help")}}</p>
					</div>
				</fieldset>
			</div>

			<div class="col-12 col-xl-6 d-flex flex-column gap-3">
				<fieldset class="card mb-0">
					<div class="card-header"><legend class="h6 fw-bold mb-0">{{tx("ai-review:classification")}}</legend></div>
					<div class="card-body">
						<div class="form-check form-switch mb-3">
							<input class="form-check-input" type="checkbox" id="ai-scoreCorrection" name="scoreCorrection" {{{ if settings.scoreCorrection }}}checked{{{ end }}}>
							<label class="form-check-label" for="ai-scoreCorrection">{{tx("ai-review:setting-scoreCorrection")}}</label>
						</div>
						<div class="row g-3 mb-3">
							<div class="col-sm-6">
								<label class="form-label" for="ai-suspiciousThreshold">{{tx("ai-review:setting-suspiciousThreshold")}}</label>
								<input class="form-control form-control-sm" id="ai-suspiciousThreshold" name="suspiciousThreshold" type="number" min="0" max="1" step="0.01" required value="{settings.suspiciousThreshold}" aria-describedby="ai-suspiciousThreshold-help">
								<div class="form-text" id="ai-suspiciousThreshold-help">{{tx("ai-review:help-suspiciousThreshold")}}</div>
							</div>
							<div class="col-sm-6">
								<label class="form-label" for="ai-abnormalThreshold">{{tx("ai-review:setting-abnormalThreshold")}}</label>
								<input class="form-control form-control-sm" id="ai-abnormalThreshold" name="abnormalThreshold" type="number" min="0" max="1" step="0.01" required value="{settings.abnormalThreshold}" aria-describedby="ai-abnormalThreshold-help">
								<div class="form-text" id="ai-abnormalThreshold-help">{{tx("ai-review:help-abnormalThreshold")}}</div>
							</div>
						</div>
						<div class="row g-3">
							<div class="col-sm-4">
								<label class="form-label" for="ai-timeoutMs">{{tx("ai-review:setting-timeoutMs")}}</label>
								<input class="form-control form-control-sm" id="ai-timeoutMs" name="timeoutMs" type="number" min="100" max="120000" step="1" required value="{settings.timeoutMs}" aria-describedby="ai-timeoutMs-help">
								<div class="form-text" id="ai-timeoutMs-help">{{tx("ai-review:help-timeoutMs")}}</div>
							</div>
							<div class="col-sm-4">
								<label class="form-label" for="ai-maxConcurrency">{{tx("ai-review:setting-maxConcurrency")}}</label>
								<input class="form-control form-control-sm" id="ai-maxConcurrency" name="maxConcurrency" type="number" min="1" max="128" step="1" required value="{settings.maxConcurrency}" aria-describedby="ai-maxConcurrency-help">
								<div class="form-text" id="ai-maxConcurrency-help">{{tx("ai-review:help-maxConcurrency")}}</div>
							</div>
							<div class="col-sm-4">
								<label class="form-label" for="ai-cacheHours">{{tx("ai-review:setting-cacheHours")}}</label>
								<input class="form-control form-control-sm" id="ai-cacheHours" name="cacheHours" type="number" min="0" max="8760" step="any" required value="{settings.cacheHours}" aria-describedby="ai-cacheHours-help">
								<div class="form-text" id="ai-cacheHours-help">{{tx("ai-review:help-cacheHours")}}</div>
							</div>
						</div>
					</div>
				</fieldset>

				<fieldset class="card mb-0">
					<div class="card-header"><legend class="h6 fw-bold mb-0">{{tx("ai-review:edit-review")}}</legend></div>
					<div class="card-body">
						<div class="form-check form-switch mb-3">
							<input class="form-check-input" type="checkbox" id="ai-editEnabled" name="editEnabled" {{{ if settings.editEnabled }}}checked{{{ end }}}>
							<label class="form-check-label" for="ai-editEnabled">{{tx("ai-review:setting-editEnabled")}}</label>
						</div>
						<div class="row g-3 mb-3">
							<div class="col-sm-6">
								<label class="form-label" for="ai-debounceSeconds">{{tx("ai-review:setting-debounceSeconds")}}</label>
								<input class="form-control form-control-sm" id="ai-debounceSeconds" name="debounceSeconds" type="number" min="0" max="3600" step="any" required value="{settings.debounceSeconds}" aria-describedby="ai-debounceSeconds-help">
								<div class="form-text" id="ai-debounceSeconds-help">{{tx("ai-review:help-debounceSeconds")}}</div>
							</div>
							<div class="col-sm-6">
								<label class="form-label" for="ai-reviewerUid">{{tx("ai-review:setting-reviewerUid")}}</label>
								<input class="form-control form-control-sm" id="ai-reviewerUid" name="reviewerUid" type="number" min="0" step="1" required value="{settings.reviewerUid}" aria-describedby="ai-reviewerUid-help">
								<div class="form-text" id="ai-reviewerUid-help">{{tx("ai-review:help-reviewerUid")}}</div>
							</div>
						</div>
						<fieldset class="mb-0">
							<legend class="form-label mb-2">{{tx("ai-review:setting-suspiciousEditAction")}}</legend>
							<div class="d-flex flex-wrap gap-3">
								<div class="form-check mb-0">
									<input class="form-check-input" id="ai-action-keep" type="radio" name="suspiciousEditAction" value="keep" {{{ if (settings.suspiciousEditAction == "keep") }}}checked{{{ end }}}>
									<label class="form-check-label" for="ai-action-keep">{{tx("ai-review:keep-visible")}}</label>
								</div>
								<div class="form-check mb-0">
									<input class="form-check-input" id="ai-action-rollback" type="radio" name="suspiciousEditAction" value="rollback" {{{ if (settings.suspiciousEditAction == "rollback") }}}checked{{{ end }}}>
									<label class="form-check-label" for="ai-action-rollback">{{tx("ai-review:rollback-pending")}}</label>
								</div>
							</div>
						</fieldset>
					</div>
				</fieldset>

				<fieldset class="card mb-0">
					<div class="card-header"><legend class="h6 fw-bold mb-0">{{tx("ai-review:profile-review")}}</legend></div>
					<div class="card-body">
						<div class="form-check form-switch mb-3">
							<input class="form-check-input" type="checkbox" id="ai-profileEnabled" name="profileEnabled" {{{ if settings.profileEnabled }}}checked{{{ end }}}>
							<label class="form-check-label" for="ai-profileEnabled">{{tx("ai-review:setting-profileEnabled")}}</label>
						</div>
						<fieldset class="mb-0">
							<legend class="form-label mb-2">{{tx("ai-review:setting-suspiciousProfileAction")}}</legend>
							<div class="d-flex flex-wrap gap-3">
								<div class="form-check mb-0">
									<input class="form-check-input" id="ai-profile-action-keep" type="radio" name="suspiciousProfileAction" value="keep" {{{ if (settings.suspiciousProfileAction == "keep") }}}checked{{{ end }}}>
									<label class="form-check-label" for="ai-profile-action-keep">{{tx("ai-review:keep-visible")}}</label>
								</div>
								<div class="form-check mb-0">
									<input class="form-check-input" id="ai-profile-action-rollback" type="radio" name="suspiciousProfileAction" value="rollback" {{{ if (settings.suspiciousProfileAction == "rollback") }}}checked{{{ end }}}>
									<label class="form-check-label" for="ai-profile-action-rollback">{{tx("ai-review:rollback-pending")}}</label>
								</div>
							</div>
						</fieldset>
					</div>
				</fieldset>
			</div>
		</div>

		<div class="d-flex align-items-center flex-wrap gap-3 mt-3">
			<button class="btn btn-primary btn-sm fw-semibold ff-secondary" type="submit" disabled>{{tx("ai-review:save")}}</button>
			<span data-save-status class="small text-secondary" role="status" aria-live="polite"></span>
		</div>
	</form>

	<section class="card mb-0" aria-labelledby="ai-audit" data-audit-section data-audit-page="{audit.page}">
		<div class="card-header d-flex align-items-center justify-content-between flex-wrap gap-2">
			<h2 class="h6 fw-bold mb-0" id="ai-audit">{{tx("ai-review:audit")}}</h2>
			<div class="d-flex align-items-center gap-3 flex-wrap">
				<div class="form-check form-switch mb-0">
					<input class="form-check-input" type="checkbox" id="ai-audit-follow" data-audit-follow>
					<label class="form-check-label small" for="ai-audit-follow">{{tx("ai-review:audit-follow")}}</label>
				</div>
				<span class="small text-muted">{{tx("ai-review:page")}} {audit.page} / {audit.pageCount}</span>
			</div>
		</div>
		<div class="card-body p-0">
			<p class="text-secondary p-3 mb-0" data-audit-empty {{{ if audit.items.length }}}hidden{{{ end }}}>{{tx("ai-review:audit-empty")}}</p>
			<div class="table-responsive ai-review-table-wrap" tabindex="0" role="region" aria-labelledby="ai-audit" data-audit-table-wrap {{{ if !audit.items.length }}}hidden{{{ end }}}>
				<table class="table table-hover table-sm align-middle mb-0 ai-review-audit-table">
					<thead>
						<tr>
							<th scope="col" class="ai-col-date text-nowrap">{{tx("ai-review:date")}}</th>
							<th scope="col" class="ai-col-post text-nowrap">{{tx("ai-review:post")}}</th>
							<th scope="col" class="ai-col-verdict text-nowrap">{{tx("ai-review:verdict")}}</th>
							<th scope="col" class="ai-col-score text-end text-nowrap">{{tx("ai-review:score")}}</th>
							<th scope="col" class="ai-col-reasons">{{tx("ai-review:reasons")}}</th>
							<th scope="col" class="ai-col-model text-nowrap">{{tx("ai-review:model")}}</th>
							<th scope="col" class="ai-col-action text-nowrap">{{tx("ai-review:action")}}</th>
							<th scope="col" class="ai-col-actor text-end text-nowrap">{{tx("ai-review:actor")}}</th>
						</tr>
					</thead>
					<tbody data-audit-body>
						{{{ each audit.items }}}
						<tr data-audit-id="{./id}">
							<td class="ai-col-date text-nowrap text-muted small"><time datetime="{./date}" title="{./date}">{{{ if ./dateText }}}{./dateText}{{{ else }}}{./date}{{{ end }}}</time></td>
							<td class="ai-col-post text-nowrap">
								{{{ if ./postUrl }}}<a href="{relative_path}{./postUrl}">#{./pid}</a>{{{ else }}}{{{ if ./userUrl }}}<a href="{relative_path}{./userUrl}">UID {./uid}</a>{{{ else }}}<span class="text-muted">{./queueId}</span>{{{ end }}}{{{ end }}}
								{{{ if ./kind }}}<span class="badge text-bg-light border ms-1">{./kind}</span>{{{ end }}}
							</td>
							<td class="ai-col-verdict text-nowrap"><span class="badge {./verdictClass}">{./verdict}</span></td>
							<td class="ai-col-score text-end text-tabular text-nowrap">{./score}</td>
							<td class="ai-col-reasons">
								{{{ if ./reasons.length }}}
								<ul class="ai-review-reasons mb-0">
									{{{ each ./reasons }}}<li>{./text}</li>{{{ end }}}
								</ul>
								{{{ end }}}
							</td>
							<td class="ai-col-model small text-muted">{./model}</td>
							<td class="ai-col-action text-nowrap small">{./action}</td>
							<td class="ai-col-actor text-end text-tabular text-nowrap small">{./actorUid}</td>
						</tr>
						{{{ end }}}
					</tbody>
				</table>
			</div>
		</div>
		<div class="card-footer d-flex align-items-center justify-content-between flex-wrap gap-2 py-2">
			<nav class="d-flex align-items-center gap-2" aria-label="{{tx("ai-review:audit-pagination")}}">
				{{{ if audit.previous }}}<a class="btn btn-light btn-sm border" href="{relative_path}{audit.previous}">{{tx("ai-review:previous")}}</a>{{{ end }}}
				<span class="small text-muted">{{tx("ai-review:page")}} {audit.page} / {audit.pageCount}</span>
				{{{ if audit.next }}}<a class="btn btn-light btn-sm border" href="{relative_path}{audit.next}">{{tx("ai-review:next")}}</a>{{{ end }}}
			</nav>
		</div>
	</section>
</div>
