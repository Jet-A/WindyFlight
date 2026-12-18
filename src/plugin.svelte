<script lang="ts">
    import bcast from '@windy/broadcast';
    import config from './pluginConfig';

    const { title } = config;
</script>

<div class="plugin__mobile-header">{title}</div>
<section class="plugin__content">
    <button
        type="button"
        class="plugin__title plugin__title--chevron-back"
        on:click={() => bcast.emit('rqstOpen', 'menu')}
    >
        {title}
    </button>
    <p>Route planning and weather cross-sections are in development.</p>
</section>
