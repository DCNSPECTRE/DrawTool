include!("../../shared/cache-format/edrawcache_format.rs");

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn verify_binary_layout_constants() {
        assert_eq!(CACHE_MAGIC, *b"EDRW");
        assert_eq!(PROJ2D_MAGIC, *b"ED2D");
        assert_eq!(std::mem::size_of::<CacheHeader>(), 160);
        assert_eq!(std::mem::size_of::<Projection2DHeader>(), 64);
        assert_eq!(std::mem::size_of::<Segment2DRecord>(), 48);
    }
}
