use std::collections::HashMap;
use std::path::{self, Path, PathBuf};

use identity_hash::IntMap;

pub fn unique_filenames(paths: IntMap<usize, PathBuf>) -> IntMap<usize, String> {
    let mut groups = HashMap::<String, IntMap<usize, PathBuf>>::new();
    let mut result = IntMap::<usize, String>::default();
    for (id, path) in paths {
        match path.file_name() {
            Some(x) => {
                let name = x.to_string_lossy().into_owned();
                let parent = path.parent().unwrap().to_path_buf();
                match groups.get_mut(&name) {
                    Some(value) => {
                        value.insert(id, parent);
                    }
                    None => {
                        let mut hm = IntMap::<usize, PathBuf>::with_capacity_and_hasher(
                            1,
                            Default::default(),
                        );
                        hm.insert(id, parent);
                        groups.insert(name, hm);
                    }
                };
            }
            None => {
                result.insert(id, path.to_string_lossy().into());
            }
        };
    }
    for (name, hm) in groups {
        if hm.len() == 1 {
            let (id, _) = hm.into_iter().next().unwrap();
            result.insert(id, name);
        } else {
            let mut parents = unique_filenames(hm);
            for parent in parents.values_mut() {
                if Path::new(parent).parent().is_none() {
                    *parent = format!("{}{}", parent, name);
                    *parent = dunce::canonicalize(Path::new(parent))
                        .unwrap()
                        .to_string_lossy()
                        .into();
                } else {
                    *parent = format!("{}{}{}", parent, path::MAIN_SEPARATOR, name);
                }
            }
            result.extend(parents);
        }
    }
    result
}
