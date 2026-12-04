<div class="ai-review ai-review-edits" id="ai-review-page">
	<header class="d-flex flex-wrap justify-content-between align-items-center gap-3 pb-3 mb-3 border-bottom">
		<h1 class="h4 fw-bold tracking-tight mb-0">{{tx("ai-review:pending-reviews")}}</h1>
		<nav class="d-flex flex-wrap align-items-center gap-2" aria-label="{{tx("ai-review:moderation")}}">
			<a class="btn btn-light btn-sm border" href="{relative_path}/post-queue">{{tx("ai-review:new-post-queue")}}</a>
			{{{ if isAdmin }}}<a class="btn btn-light btn-sm border" href="{relative_path}/admin/plugins/ai-review">{{tx("ai-review:settings")}}</a>{{{ end }}}
			<button class="btn btn-outline-secondary btn-sm" type="button" data-refresh>{{tx("ai-review:refresh")}}</button>
		</nav>
	</header>

	{{{ if filters.length }}}
	<nav class="ai-review-filter-nav mb-3" aria-label="{{tx("ai-review:filter-type")}}">
		<ul class="nav nav-pills flex-nowrap gap-1">
			{{{ each filters }}}
			<li class="nav-item flex-shrink-0">
				<a class="nav-link btn-sm {{{ if ./active }}}active{{{ end }}}" href="{relative_path}{./url}" {{{ if ./active }}}aria-current="page"{{{ end }}}>
					{{{ if ./isAll }}}{{tx("ai-review:filter-all")}}{{{ end }}}
					{{{ if ./isEdit }}}{{tx("ai-review:filter-edit")}}{{{ end }}}
					{{{ if ./isAboutMe }}}{{tx("ai-review:filter-aboutme")}}{{{ end }}}
					{{{ if ./isSignature }}}{{tx("ai-review:filter-signature")}}{{{ end }}}
				</a>
			</li>
			{{{ end }}}
		</ul>
	</nav>
	{{{ end }}}

	{{{ if !historyEnabled }}}
	<div class="alert alert-warning" role="alert">{{tx("ai-review:history-warning")}}</div>
	{{{ end }}}

	<noscript><div class="alert alert-info">{{tx("ai-review:edits-noscript")}}</div></noscript>
	<div data-list-status class="small text-secondary mb-2" role="status" aria-live="polite"></div>
	<div data-list-error class="alert alert-danger" role="alert" tabindex="-1" hidden></div>
	<div data-stale class="alert alert-warning" role="alert" hidden>
		<div class="d-flex flex-wrap align-items-center justify-content-between gap-2">
			<p class="mb-0">{{tx("ai-review:stale-revision")}}</p>
			<button class="btn btn-outline-dark btn-sm" type="button" data-refresh>{{tx("ai-review:reload-latest")}}</button>
		</div>
	</div>

	{{{ if !items.length }}}
	<div class="card">
		<div class="card-body py-5 text-center">
			<h2 class="h5 mb-2">{{tx("ai-review:pending-empty")}}</h2>
			<p class="text-secondary small mb-0">{{tx("ai-review:pending-empty-help")}}</p>
		</div>
	</div>
	{{{ end }}}

	<div class="d-flex flex-column gap-3" data-pending-list>
		{{{ each items }}}
		<article class="card" data-type="{./itemType}" data-target-id="{./targetId}" {{{ if ./pid }}}data-pid="{./pid}"{{{ end }}} data-revision="{./revision}" aria-labelledby="ai-item-{./cardId}">
			<div class="row g-0">
				<div class="col-lg-3 border-end-lg bg-body-tertiary rounded-start">
					<dl class="p-3 mb-0 small ai-review-meta">
						<div class="d-flex justify-content-between gap-2 pb-2 mb-2 border-bottom">
							<dt class="text-muted fw-normal">{{tx("ai-review:type")}}</dt>
							<dd class="mb-0">
								<span class="badge text-bg-light border">
									{{{ if ./isEdit }}}{{tx("ai-review:type-edit")}}{{{ end }}}
									{{{ if ./isAboutMe }}}{{tx("ai-review:type-aboutme")}}{{{ end }}}
									{{{ if ./isSignature }}}{{tx("ai-review:type-signature")}}{{{ end }}}
								</span>
							</dd>
						</div>
						<div class="d-flex justify-content-between gap-2 pb-2 mb-2 border-bottom">
							<dt class="text-muted fw-normal">{{tx("ai-review:verdict")}}</dt>
							<dd class="mb-0"><span class="badge {./verdictClass}">{./verdict}</span></dd>
						</div>
						<div class="d-flex justify-content-between gap-2 pb-2 mb-2 border-bottom">
							<dt class="text-muted fw-normal">{{tx("ai-review:score")}}</dt>
							<dd class="mb-0 text-tabular fw-semibold">{./score}</dd>
						</div>
						<div class="d-flex justify-content-between gap-2 pb-2 mb-2 border-bottom">
							<dt class="text-muted fw-normal">{{tx("ai-review:author")}}</dt>
							<dd class="mb-0 text-tabular">
								{{{ if ./userUrl }}}<a class="text-decoration-none" href="{relative_path}{./userUrl}">{{{ if ./username }}}{./username} ({./uid}){{{ else }}}{./uid}{{{ end }}}</a>{{{ else }}}{./uid}{{{ end }}}
							</dd>
						</div>
						{{{ if ./isEdit }}}
						<div class="d-flex justify-content-between gap-2 pb-2 mb-2 border-bottom">
							<dt class="text-muted fw-normal">{{tx("ai-review:category")}}</dt>
							<dd class="mb-0 text-tabular">{./cid}</dd>
						</div>
						{{{ end }}}
						<div class="d-flex justify-content-between gap-2 pb-2 mb-2 border-bottom">
							<dt class="text-muted fw-normal">{{tx("ai-review:model")}}</dt>
							<dd class="mb-0 text-break text-end">{./model}</dd>
						</div>
						<div class="d-flex justify-content-between gap-2">
							<dt class="text-muted fw-normal">{{tx("ai-review:date")}}</dt>
							<dd class="mb-0 text-end"><time datetime="{./date}" title="{./date}">{{{ if ./dateText }}}{./dateText}{{{ else }}}{./date}{{{ end }}}</time></dd>
						</div>
					</dl>
				</div>
				<div class="col-lg-9 d-flex flex-column">
					<div class="card-body d-flex flex-column gap-3 flex-grow-1">
						<div class="d-flex flex-wrap justify-content-between align-items-start gap-2">
							<h2 class="h5 text-break mb-0" id="ai-item-{./cardId}">
								{{{ if ./isEdit }}}
								<a class="text-decoration-none" href="{relative_path}{./postUrl}">{{{ if ./title }}}{./title}{{{ else }}}{{tx("ai-review:post")}} #{./pid}{{{ end }}}</a>
								{{{ else }}}
								<a class="text-decoration-none" href="{relative_path}{./userUrl}">{{{ if ./username }}}{./username}{{{ else }}}UID {./uid}{{{ end }}}</a>
								{{{ end }}}
							</h2>
						</div>

						<div>
							<h3 class="h6 text-muted mb-2">{{tx("ai-review:reasons")}}</h3>
							<ul class="ai-review-reasons mb-0">
								{{{ each ./reasons }}}<li class="text-break">{./text}</li>{{{ end }}}
							</ul>
						</div>

						{{{ if ./rolledBack }}}
						<p class="alert alert-info py-2 px-3 small mb-0">{{tx("ai-review:already-rolled-back")}}</p>
						{{{ end }}}

						<details class="ai-review-snapshot">
							<summary class="small fw-medium py-1">{{tx("ai-review:reviewed-content")}}</summary>
							<pre class="ai-review-content border rounded p-3 mt-2 mb-0 bg-body-tertiary">{./content}</pre>
						</details>
					</div>

					<div class="card-footer d-flex flex-wrap justify-content-end gap-2 py-2" role="group" aria-label="{{tx("ai-review:review-actions")}}">
						<button type="button" class="btn btn-primary btn-sm" data-action="approve">{{tx("ai-review:approve")}}</button>
						{{{ if ./isEdit }}}
						<button type="button" class="btn btn-outline-secondary btn-sm" data-action="rollback" {{{ if !historyEnabled }}}disabled{{{ end }}}>{{tx("ai-review:rollback")}}</button>
						<button type="button" class="btn btn-outline-danger btn-sm" data-action="delete">{{tx("ai-review:delete")}}</button>
						{{{ else }}}
						<button type="button" class="btn btn-outline-secondary btn-sm" data-action="rollback">{{tx("ai-review:rollback")}}</button>
						<button type="button" class="btn btn-outline-danger btn-sm" data-action="clear">{{tx("ai-review:clear-field")}}</button>
						{{{ end }}}
					</div>
				</div>
			</div>
		</article>
		{{{ end }}}
	</div>

	<nav class="d-flex align-items-center justify-content-between flex-wrap gap-2 my-4" aria-label="{{tx("ai-review:pending-pagination")}}">
		<div class="d-flex align-items-center gap-2">
			{{{ if previous }}}<a class="btn btn-light btn-sm border" href="{relative_path}{previous}">{{tx("ai-review:previous")}}</a>{{{ end }}}
			<span class="small text-muted">{{tx("ai-review:page")}} {page} / {pageCount}</span>
			{{{ if next }}}<a class="btn btn-light btn-sm border" href="{relative_path}{next}">{{tx("ai-review:next")}}</a>{{{ end }}}
		</div>
	</nav>
</div>
